// ============================================================================
// PARTE 1: ESTRUTURA DE DADOS (TCB), CLASSIFICAÇÃO DE TIPOS E ESCALONADORES
// ============================================================================

// Identifica se o ID segue o padrão de servidor do Projeto B (Req. 2):
// BSxx (Background), PSxx (Polling), DSxx (Deferrable), SSxx (Sporadic)
function detectarTipoServidor(id) {
  const match = String(id).trim().match(/^(BS|PS|DS|SS)\d+$/i);
  return match ? match[1].toUpperCase() : null;
}

// Interpreta e valida a lista de ocorrências de uma tarefa esporádica (Req. 1.3 - Projeto B)
function parsearEventosEsporadica(listaEventosStr, ingressoBase, periodoMinimo) {
  if (!listaEventosStr || listaEventosStr.trim().length === 0) {
    throw new Error("Tarefa esporádica (período < 0) deve informar os instantes relativos em 'lista_eventos' (ex.: 0, 10, 22).");
  }

  const partes = listaEventosStr.split(',').map(s => s.trim()).filter(s => s.length > 0);
  if (partes.length === 0) {
    throw new Error("Lista de eventos da tarefa esporádica está vazia.");
  }

  const relativos = partes.map(p => {
    const val = parseInt(p, 10);
    if (isNaN(val) || val < 0) {
      throw new Error(`Instante relativo inválido ('${p}') na lista_eventos. Deve ser inteiro >= 0.`);
    }
    return val;
  });

  // Garante ordenação cronológica e valida a propriedade de período mínimo entre ocorrências consecutivas (Req. 1.3)
  for (let i = 1; i < relativos.length; i++) {
    if (relativos[i] < relativos[i - 1]) {
      throw new Error(`Os instantes em lista_eventos (${listaEventosStr}) devem estar em ordem crescente.`);
    }
    const intervalo = relativos[i] - relativos[i - 1];
    if (intervalo < periodoMinimo) {
      throw new Error(
        `Violação de período mínimo (Req. 1.3): intervalo entre ocorrências ${relativos[i - 1]} e ${relativos[i]} é ${intervalo}, menor que o período mínimo ${periodoMinimo}.`
      );
    }
  }

  return relativos.map(rel => ingressoBase + rel);
}

// Classe Task Control Block (TCB) - Requisito 1.3 (Parte A) e Requisitos 1.2, 1.3, 2 (Parte B)
class TCB {
  constructor(id, cor, ingresso, duracao, periodo, prazo, listaEventos) {
    this.id = String(id).trim();
    this.cor = cor.startsWith('#') ? cor : `#${cor}`;
    this.ingresso = parseInt(ingresso, 10);
    this.duracao = parseInt(duracao, 10);
    this.periodo = parseInt(periodo, 10); // >0: periódica/servidor | 0: aperiódica (Req. 1.2) | <0: esporádica (Req. 1.3)
    this.prazo = parseInt(prazo, 10);
    this.listaEventos = listaEventos || "";

    // Classificação do tipo de tarefa conforme Projeto B
    this.tipoServidor = (this.periodo > 0) ? detectarTipoServidor(this.id) : null;
    if (this.tipoServidor) {
      this.tipoTarefa = "SERVIDOR";
    } else if (this.periodo === 0) {
      this.tipoTarefa = "APERIODICA";
    } else if (this.periodo < 0) {
      this.tipoTarefa = "ESPORADICA";
    } else {
      this.tipoTarefa = "PERIODICA";
    }

    // Controle específico para Tarefas Esporádicas (Req. 1.3)
    this.periodoMinimo = (this.tipoTarefa === "ESPORADICA") ? Math.abs(this.periodo) : 0;
    this.instantesChegadaAbsolutos = (this.tipoTarefa === "ESPORADICA")
      ? parsearEventosEsporadica(this.listaEventos, this.ingresso, this.periodoMinimo)
      : [];
    this.indiceProximaChegada = 0;
    this.filaInstanciasEsporadica = [];

    // Controle específico para Servidores (Req. 2 e 2.1: BS, PS, DS, SS)
    this.capacidadeMaxima = (this.tipoTarefa === "SERVIDOR") ? this.duracao : 0;
    this.capacidadeRestante = (this.tipoTarefa === "SERVIDOR") ? this.duracao : 0;
    this.ssReposicoesPendentes = []; // Usado pelo Sporadic Server (SSxx): [{ tickReposicao, quantidade }]
    this.ssInicioRajada = null;      // Tick em que a rajada ativa do SSxx começou
    this.ssConsumoAtual = 0;         // Capacidade consumida na rajada ativa do SSxx

    // Estado inicial da tarefa/servidor
    if (this.tipoTarefa === "ESPORADICA") {
      this.estado = "AGUARDANDO_INGRESSO";
    } else {
      this.estado = (this.ingresso === 0) ? "PRONTA" : "AGUARDANDO_INGRESSO";
    }

    this.tempoRestanteCPU = this.duracao;
    this.inicioCicloAtual = this.ingresso;
    this.proximoIngresso = this.ingresso;
    this.deadlineAtual = this.ingresso + this.prazo;
    this.deadlinePerdidoRegistrado = false;
    this.execucoesConcluidas = 0;

    // Controle de execução e preempção nas CPUs
    this.cpuAtual = -1;
    this.ticksExecutadosContinuos = 0;
    this.sofreuPreempcaoQuantum = false;
  }
}

// Ordenação natural para IDs em string (ex.: "2" < "10" e "T2" < "T10"), case-insensitive (Req. 2.5 e 3.3.2)
function compararIds(idA, idB) {
  return String(idA).localeCompare(String(idB), undefined, {
    numeric: true,
    sensitivity: 'base'
  });
}

// Escalonadores principais (RM e EDF) para tarefas periódicas e servidores (Req. 4 e 4.2)
const Escalonadores = {
  RM: {
    nome: "Rate Monotonic",
    comparar: (a, b) => a.periodo - b.periodo
  },
  EDF: {
    nome: "Earliest Deadline First",
    comparar: (a, b) => a.deadlineAtual - b.deadlineAtual
  }
};

// Políticas internas da Fila Global de Tarefas Aperiódicas/Esporádicas (Req. 2.2 - Projeto B)
const PoliticasAperiodicas = {
  FIFO: {
    nome: "FIFO (Ordem de Chegada)",
    comparar: (a, b) => {
      if (a.inicioCicloAtual !== b.inicioCicloAtual) return a.inicioCicloAtual - b.inicioCicloAtual;
      return compararIds(a.id, b.id);
    }
  },
  EDF: {
    nome: "EDF (Menor Deadline)",
    comparar: (a, b) => {
      if (a.deadlineAtual !== b.deadlineAtual) return a.deadlineAtual - b.deadlineAtual;
      return a.inicioCicloAtual - b.inicioCicloAtual;
    }
  },
  SJF: {
    nome: "SJF (Menor Duração)",
    comparar: (a, b) => {
      if (a.tempoRestanteCPU !== b.tempoRestanteCPU) return a.tempoRestanteCPU - b.tempoRestanteCPU;
      return a.inicioCicloAtual - b.inicioCicloAtual;
    }
  }
};

// Configuração global e históricos da simulação
let configSistema = {
  algoritmo: "RM",
  quantum: 2,
  qtdCpus: 2,
  politicaAperiodica: "FIFO",
  tarefas: [],
  tickAtual: 0
};

let ultimoConteudoTexto = null;
let historicoEstados = [];
let historicoExecucaoGantt = [];
let eventosGantt = [];

// ============================================================================
// PARTE 2: TESTE DE ESCALONABILIDADE PRÉ-ADMISSÃO (REQUISITO 3 - PROJETO B)
// ============================================================================

// Avalia matematicamente tarefas periódicas, servidores, aperiódicas e esporádicas
// ANTES de qualquer tarefa ser aceita e incluída na simulação (Requisito 3).
function executarTesteEscalonabilidade(listaTarefas, algoritmo, qtdCpus) {
  const periodicas = listaTarefas.filter(t => t.tipoTarefa === "PERIODICA");
  const servidoresFg = listaTarefas.filter(t => t.tipoTarefa === "SERVIDOR" && t.tipoServidor !== "BS");
  const servidoresBg = listaTarefas.filter(t => t.tipoTarefa === "SERVIDOR" && t.tipoServidor === "BS");
  const aperiodicas = listaTarefas.filter(t => t.tipoTarefa === "APERIODICA");
  const esporadicas = listaTarefas.filter(t => t.tipoTarefa === "ESPORADICA");

  const detalhes = [];
  let uPeriodicas = 0;
  let uServidoresFg = 0;
  let uEsporadicas = 0;
  let dTotal = 0;
  let maxUtilIndividual = 0;
  let prazoMenorQuePeriodo = false;

  // 1. Utilização e densidade das tarefas periódicas
  periodicas.forEach(t => {
    const u = t.duracao / t.periodo;
    const d = t.duracao / Math.min(t.periodo, t.prazo);
    if (t.prazo < t.periodo) prazoMenorQuePeriodo = true;
    uPeriodicas += u;
    dTotal += d;
    maxUtilIndividual = Math.max(maxUtilIndividual, d);
    detalhes.push(`Periódica ${t.id}: U = ${t.duracao}/${t.periodo} = ${(u * 100).toFixed(1)}%`);
  });

  // 2. Utilização e largura de banda dos servidores
  servidoresFg.forEach(s => {
    const u = s.duracao / s.periodo;
    const d = s.duracao / Math.min(s.periodo, s.prazo);
    if (s.prazo < s.periodo) prazoMenorQuePeriodo = true;
    uServidoresFg += u;
    dTotal += d;
    maxUtilIndividual = Math.max(maxUtilIndividual, d);
    detalhes.push(`Servidor ${s.id} (${s.tipoServidor}): Banda U_s = ${s.duracao}/${s.periodo} = ${(u * 100).toFixed(1)}%`);
  });

  servidoresBg.forEach(s => {
    detalhes.push(`Servidor ${s.id} (BS - Background): U_s = 0.0% (usa apenas tempo ocioso das CPUs)`);
  });

  // 3. Carga das tarefas esporádicas e aperiódicas
  esporadicas.forEach(e => {
    const u = e.duracao / e.periodoMinimo;
    uEsporadicas += u;
    detalhes.push(`Esporádica ${e.id}: U_max = ${e.duracao}/${e.periodoMinimo} = ${(u * 100).toFixed(1)}% (${e.instantesChegadaAbsolutos.length} ocorrências)`);
  });

  aperiodicas.forEach(a => {
    detalhes.push(`Aperiódica ${a.id}: C = ${a.duracao} ticks, Prazo = ${a.prazo} (período = 0 na TCB)`);
  });

  const uTotalSistema = uPeriodicas + uServidoresFg;
  const totalServidores = servidoresFg.length + servidoresBg.length;
  const nTarefasEscalona = periodicas.length + servidoresFg.length;

  // Verificação 1: Existência de servidor se houver tarefas aperiódicas ou esporádicas (Req. 1.1)
  if ((aperiodicas.length > 0 || esporadicas.length > 0) && totalServidores === 0) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: "NÃO ESCALONÁVEL: Existem tarefas aperiódicas/esporádicas, mas nenhum servidor (BS/PS/DS/SS) foi configurado para atendê-las (Req. 1.1).",
      detalhes
    };
  }

  // Verificação 2: Nenhuma tarefa/servidor individual pode exigir mais de 100% de 1 CPU
  if (maxUtilIndividual > 1.0 + 1e-9) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: `NÃO ESCALONÁVEL: Uma tarefa ou servidor possui densidade individual maior que 100% de uma CPU (${(maxUtilIndividual * 100).toFixed(1)}%).`,
      detalhes
    };
  }

  // Verificação 3: Condição necessária de capacidade total nas CPUs (U_total <= qtdCpus)
  if (uTotalSistema > qtdCpus + 1e-9) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: `NÃO ESCALONÁVEL (Sobrecarga): Utilização total U = ${(uTotalSistema * 100).toFixed(1)}% excede a capacidade de ${qtdCpus} CPU(s) (${qtdCpus * 100}%).`,
      detalhes
    };
  }

  // Verificação 4: Capacidade dos servidores frente às esporádicas (se não houver Background Server)
  if (esporadicas.length > 0 && servidoresBg.length === 0 && uEsporadicas > uServidoresFg + 1e-9) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: `NÃO ESCALONÁVEL: Utilização máxima das esporádicas (${(uEsporadicas * 100).toFixed(1)}%) supera a banda total dos servidores (${(uServidoresFg * 100).toFixed(1)}%).`,
      detalhes
    };
  }

  // Verificação 5: Critério específico do algoritmo escolhido (RM vs EDF)
  if (algoritmo === "EDF") {
    const limiteEdf = qtdCpus - (qtdCpus - 1) * maxUtilIndividual;
    if (!prazoMenorQuePeriodo && uTotalSistema <= limiteEdf + 1e-9) {
      return {
        escalonavel: true,
        nivel: "ok",
        mensagem: `ESCALONÁVEL (EDF): U_total = ${(uTotalSistema * 100).toFixed(1)}% <= Limite Suficiente ${(limiteEdf * 100).toFixed(1)}% (${qtdCpus} CPU(s)).`,
        detalhes
      };
    }
    if (dTotal <= qtdCpus + 1e-9) {
      return {
        escalonavel: true,
        nivel: "ok",
        mensagem: `ESCALONÁVEL (EDF - Densidade): Δ_total = ${(dTotal * 100).toFixed(1)}% <= ${qtdCpus * 100}% (${qtdCpus} CPU(s)).`,
        detalhes
      };
    }
    return {
      escalonavel: true,
      nivel: "warn",
      mensagem: `ADMITIDO COM RESSALVA (EDF): U_total = ${(uTotalSistema * 100).toFixed(1)}% <= ${qtdCpus * 100}%, mas prazos restritos (D < T) podem gerar atrasos pontuais.`,
      detalhes
    };
  } else {
    // Rate Monotonic (RM): Limite de Liu & Layland + Análise de Tempo de Resposta (RTA)
    const limiteLL = nTarefasEscalona > 0
      ? qtdCpus * nTarefasEscalona * (Math.pow(2, 1 / nTarefasEscalona) - 1)
      : qtdCpus;

    if (!prazoMenorQuePeriodo && uTotalSistema <= limiteLL + 1e-9) {
      return {
        escalonavel: true,
        nivel: "ok",
        mensagem: `ESCALONÁVEL (RM - Liu & Layland): U_total = ${(uTotalSistema * 100).toFixed(1)}% <= Limite ${(limiteLL * 100).toFixed(1)}% (${qtdCpus} CPU(s)).`,
        detalhes
      };
    }

    // Análise de Tempo de Resposta (RTA) quando U_total está entre o limite de Liu & Layland e qtdCpus
    const ordenadasRM = [...periodicas, ...servidoresFg].sort((a, b) => a.periodo - b.periodo);
    let rtaPassou = true;
    for (let i = 0; i < ordenadasRM.length; i++) {
      const ti = ordenadasRM[i];
      let r = ti.duracao;
      let iter = 0;
      while (iter < 100) {
        let interferencia = 0;
        for (let j = 0; j < i; j++) {
          const tj = ordenadasRM[j];
          interferencia += Math.ceil(r / tj.periodo) * tj.duracao;
        }
        const rNovo = ti.duracao + Math.floor(interferencia / qtdCpus);
        if (rNovo === r) break;
        r = rNovo;
        if (r > ti.prazo) {
          rtaPassou = false;
          break;
        }
        iter++;
      }
      if (r > ti.prazo) rtaPassou = false;
    }

    if (rtaPassou) {
      return {
        escalonavel: true,
        nivel: "ok",
        mensagem: `ESCALONÁVEL (RM - Teste Exato RTA): U_total = ${(uTotalSistema * 100).toFixed(1)}% aprovado na Análise de Tempo de Resposta.`,
        detalhes
      };
    }

    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: `NÃO ESCALONÁVEL (RM - Falha no Teste RTA): U_total = ${(uTotalSistema * 100).toFixed(1)}% excede o tempo de resposta garantido para os prazos informados.`,
      detalhes
    };
  }
}

function atualizarPainelEscalonabilidade(resultado) {
  const box = document.getElementById('schedulabilityOutput');
  if (!box) return;
  box.className = "sched-box" + (resultado.nivel === "fail" ? " fail" : resultado.nivel === "warn" ? " warn" : "");
  box.innerHTML = `<strong>${resultado.mensagem}</strong><br><small>${resultado.detalhes.join(" &nbsp;|&nbsp; ")}</small>`;
}

// ============================================================================
// PARTE 3: INICIALIZAÇÃO, PARSER DO ARQUIVO E ATIVAÇÕES INICIAIS
// ============================================================================

window.addEventListener('DOMContentLoaded', () => {
  carregarCenarioPadrao();
  conectarEventos();
});

function registrarEventosIniciaisTickZero(tarefas) {
  tarefas.forEach(t => {
    if (t.tipoTarefa === "PERIODICA" && t.ingresso === 0) {
      eventosGantt.push({ tick: 0, taskId: t.id, tipo: "INGRESSO" });
      eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
    } else if (t.tipoTarefa === "APERIODICA" && t.ingresso === 0) {
      eventosGantt.push({ tick: 0, taskId: t.id, tipo: "INGRESSO" });
      eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
    } else if (t.tipoTarefa === "SERVIDOR" && t.ingresso === 0) {
      eventosGantt.push({ tick: 0, taskId: t.id, tipo: "INGRESSO" });
      if (t.tipoServidor !== "BS") {
        eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
      }
    }
  });
}

// Carrega valores padrão demonstrando Projeto B (Periódicas + Deferrable Server + Aperiódica + Esporádica)
function carregarCenarioPadrao() {
  ultimoConteudoTexto = null;
  configSistema.algoritmo = "RM";
  configSistema.quantum = 2;
  configSistema.qtdCpus = 2;
  configSistema.politicaAperiodica = "FIFO";
  configSistema.tickAtual = 0;
  historicoEstados = [];
  historicoExecucaoGantt = [];
  eventosGantt = [];

  const tarefasIniciais = [
    new TCB("T1", "2563EB", "0", "2", "6", "6", ""),
    new TCB("T2", "16A34A", "0", "3", "10", "10", ""),
    new TCB("DS01", "D97706", "0", "2", "8", "8", ""),
    new TCB("Ap01", "9333EA", "2", "2", "0", "9", ""),
    new TCB("Esp01", "DC2626", "1", "1", "-7", "5", "0, 7, 15")
  ];

  const teste = executarTesteEscalonabilidade(tarefasIniciais, configSistema.algoritmo, configSistema.qtdCpus);
  atualizarPainelEscalonabilidade(teste);

  configSistema.tarefas = tarefasIniciais;
  configSistema.tarefas.sort((a, b) => compararIds(b.id, a.id));
  registrarEventosIniciaisTickZero(configSistema.tarefas);

  document.getElementById('logOutput').innerHTML = "";
  log(`Sistema inicializado (Projeto B): Algoritmo=${configSistema.algoritmo}, Quantum=${configSistema.quantum}, CPUs=${configSistema.qtdCpus}, Política Fila=${configSistema.politicaAperiodica}`);
  log(`Teste de Escalonabilidade: ${teste.mensagem}`);

  atualizarCamposGlobaisGUI();
  atualizarDropdownTarefas();
  atualizarMetricasCPUs();
  desenharGantt();
}

function reiniciarSimulacao() {
  if (ultimoConteudoTexto) {
    parseConfigFile(ultimoConteudoTexto);
    log(`Simulação reiniciada para as configurações iniciais do arquivo!`);
  } else {
    carregarCenarioPadrao();
  }

  document.getElementById('btnStep').disabled = false;
  document.getElementById('btnRunAll').disabled = false;
  document.getElementById('btnBack').disabled = true;

  atualizarCamposGlobaisGUI();
  atualizarDropdownTarefas();
  atualizarMetricasCPUs();
  desenharGantt();
}

function conectarEventos() {
  document.getElementById('fileInput').addEventListener('change', carregarArquivoConfig);
  document.getElementById('btnStep').addEventListener('click', () => avancarTick(true));
  document.getElementById('btnBack').addEventListener('click', retrocederTick);
  document.getElementById('btnRunAll').addEventListener('click', executarTudo);
  document.getElementById('btnReset').addEventListener('click', reiniciarSimulacao);
  document.getElementById('btnExport').addEventListener('click', exportarGanttParaPNG);
  document.getElementById('btnApplyGlobalEdit').addEventListener('click', aplicarModificacaoGlobal);
  document.getElementById('btnApplyEdit').addEventListener('click', aplicarModificacaoTarefa);
  document.getElementById('btnCreateTask').addEventListener('click', criarNovaTarefaDinamica);
  document.getElementById('selectTaskEdit').addEventListener('change', carregarCamposEdicao);
}

function carregarArquivoConfig(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(evt) {
    try {
      const conteudo = evt.target.result;
      parseConfigFile(conteudo);
      ultimoConteudoTexto = conteudo;
      log(`Arquivo carregado e aprovado no Teste de Escalonabilidade! Algoritmo: ${configSistema.algoritmo}, Quantum: ${configSistema.quantum}, CPUs: ${configSistema.qtdCpus}`);

      document.getElementById('btnStep').disabled = false;
      document.getElementById('btnRunAll').disabled = false;
      document.getElementById('btnBack').disabled = true;

      atualizarCamposGlobaisGUI();
      atualizarDropdownTarefas();
      atualizarMetricasCPUs();
      desenharGantt();
    } catch (err) {
      alert(`Erro no Arquivo de Configuração: ${err.message}`);
      log(`ERRO DE CONFIGURAÇÃO: ${err.message}`);
    }
  };
  reader.readAsText(file);
}

// Interpreta e valida o arquivo texto conforme Parte A (Req. 3.3) e Parte B (Req. 1, 2 e 3)
function parseConfigFile(conteudoTexto) {
  const linhas = conteudoTexto.split(/\r?\n/);
  const linhasValidas = [];

  for (let linha of linhas) {
    linha = linha.trim();
    if (linha.endsWith(';')) linha = linha.slice(0, -1).trim();
    if (linha.length > 0) linhasValidas.push(linha);
  }

  if (linhasValidas.length < 2) {
    throw new Error("O arquivo deve conter pelo menos 2 linhas: parâmetros do sistema e uma tarefa.");
  }

  const pGlobal = linhasValidas[0].split(';');
  if (pGlobal.length < 3) {
    throw new Error("Linha 1 inválida. Formato esperado: algoritmo; quantum; qtde_cpus");
  }

  const algo = pGlobal[0].trim().toUpperCase();
  const quantum = parseInt(pGlobal[1].trim(), 10);
  const qtdCpus = parseInt(pGlobal[2].trim(), 10);

  if (!Escalonadores[algo]) {
    throw new Error(`Algoritmo '${pGlobal[0].trim()}' não suportado. Use RM ou EDF.`);
  }
  if (isNaN(quantum) || quantum < 0) {
    throw new Error(`Quantum inválido ('${pGlobal[1].trim()}'). Deve ser um inteiro >= 0.`);
  }
  if (isNaN(qtdCpus) || qtdCpus < 1) {
    throw new Error(`Quantidade de CPUs inválida ('${pGlobal[2].trim()}'). Deve ser >= 1.`);
  }

  const tarefasLidas = [];
  const idsRegistrados = new Set();

  for (let i = 1; i < linhasValidas.length; i++) {
    const pTask = linhasValidas[i].split(';');
    if (pTask.length < 6) {
      throw new Error(`Linha ${i + 1} incompleta. Esperado: id;cor;ingresso;duracao;periodo;prazo;[eventos]`);
    }

    const id = pTask[0].trim();
    const cor = pTask[1].trim();
    const ingresso = parseInt(pTask[2].trim(), 10);
    const duracao = parseInt(pTask[3].trim(), 10);
    const periodo = parseInt(pTask[4].trim(), 10);
    const prazo = parseInt(pTask[5].trim(), 10);
    const eventos = pTask[6] ? pTask[6].trim() : "";

    if (!id) throw new Error(`Linha ${i + 1}: O ID da tarefa não pode ser vazio.`);

    const idNormalizado = id.toLowerCase();
    if (idsRegistrados.has(idNormalizado)) {
      throw new Error(`Linha ${i + 1}: ID duplicado '${id}'. Cada tarefa deve ter um ID único.`);
    }
    idsRegistrados.add(idNormalizado);

    if (!/^#?[0-9A-Fa-f]{6}$/.test(cor)) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Cor RGB hexadecimal inválida ('${cor}').`);
    }
    if (isNaN(ingresso) || ingresso < 0) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Instante de ingresso inválido.`);
    }
    if (isNaN(duracao) || duracao <= 0) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Duração deve ser maior que zero.`);
    }
    if (isNaN(periodo)) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Período inválido (use >0 periódica/servidor, 0 aperiódica, <0 esporádica).`);
    }
    if (isNaN(prazo) || prazo <= 0) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Prazo (deadline) deve ser maior que zero.`);
    }

    // Valida se um ID com prefixo de servidor (BS/PS/DS/SS) tem período > 0
    if (detectarTipoServidor(id) && periodo <= 0) {
      throw new Error(`Linha ${i + 1} (Servidor ${id}): Servidores devem ser configurados como tarefas periódicas (período > 0).`);
    }

    // Cria a TCB (valida automaticamente período mínimo e lista_eventos de esporádicas - Req. 1.3)
    const task = new TCB(id, cor, ingresso, duracao, periodo, prazo, eventos);
    tarefasLidas.push(task);
  }

  // Requisito 3 (Projeto B): Executar o teste de escalonabilidade ANTES de aceitar as tarefas na simulação
  const resultadoTeste = executarTesteEscalonabilidade(tarefasLidas, algo, qtdCpus);
  atualizarPainelEscalonabilidade(resultadoTeste);

  document.getElementById('logOutput').innerHTML = "";
  log(`Teste de Escalonabilidade: ${resultadoTeste.mensagem}`);
  resultadoTeste.detalhes.forEach(d => log(`   • ${d}`));

  if (!resultadoTeste.escalonavel) {
    throw new Error(resultadoTeste.mensagem);
  }

  configSistema.algoritmo = algo;
  configSistema.quantum = quantum;
  configSistema.qtdCpus = qtdCpus;
  configSistema.tarefas = tarefasLidas;
  configSistema.tickAtual = 0;
  historicoEstados = [];
  historicoExecucaoGantt = [];
  eventosGantt = [];

  configSistema.tarefas.sort((a, b) => compararIds(b.id, a.id));
  registrarEventosIniciaisTickZero(configSistema.tarefas);
}

// ============================================================================
// PARTE 4: COMPARAÇÃO DETERMINÍSTICA, DESEMPATE (REQ. 4.3) E FILA DE SERVIDORES
// ============================================================================

// Compara duas tarefas elegíveis para a CPU (Periódicas e Servidores) usando critérios determinísticos
function compararDeterministico(a, b, tarefasExecutandoAnterior, cpuAtual) {
  // Background Server (BSxx) possui sempre a menor prioridade (executa apenas quando CPUs estariam ociosas - Req. 2)
  const aIsBg = a.tipoServidor === "BS";
  const bIsBg = b.tipoServidor === "BS";
  if (aIsBg !== bIsBg) return aIsBg ? 1 : -1;

  // 0. Critério principal do algoritmo selecionado (RM: menor período; EDF: menor deadlineAtual)
  const compBase = Escalonadores[configSistema.algoritmo].comparar(a, b);
  if (compBase !== 0) return compBase;

  // 1. Critério 1 (Req. 4.3): tarefa que estava executando imediatamente antes (evita troca de contexto)
  const aEstavaNaCpuAtual = !a.sofreuPreempcaoQuantum && tarefasExecutandoAnterior[cpuAtual]?.id === a.id;
  const bEstavaNaCpuAtual = !b.sofreuPreempcaoQuantum && tarefasExecutandoAnterior[cpuAtual]?.id === b.id;
  if (aEstavaNaCpuAtual !== bEstavaNaCpuAtual) return aEstavaNaCpuAtual ? -1 : 1;

  const aEstavaEmAlgumaCpu = !a.sofreuPreempcaoQuantum && tarefasExecutandoAnterior.some(t => t?.id === a.id);
  const bEstavaEmAlgumaCpu = !b.sofreuPreempcaoQuantum && tarefasExecutandoAnterior.some(t => t?.id === b.id);
  if (aEstavaEmAlgumaCpu !== bEstavaEmAlgumaCpu) return aEstavaEmAlgumaCpu ? -1 : 1;

  // 2. Critério 2 (Req. 4.3): prazo da tarefa
  if (a.prazo !== b.prazo) return a.prazo - b.prazo;

  // 3. Critério 3 (Req. 4.3): instante de ingresso da tarefa
  if (a.ingresso !== b.ingresso) return a.ingresso - b.ingresso;

  // 4. Critério 4 (Req. 4.3): duração da tarefa
  if (a.duracao !== b.duracao) return a.duracao - b.duracao;

  return 0;
}

// Seleciona a próxima tarefa/servidor para a CPU atual, aplicando sorteio (Critério 5) apenas em empate real
function selecionarProximaTarefa(candidatos, tarefasExecutandoAnterior, cpuAtual, tickAtual) {
  if (candidatos.length === 0) return null;

  candidatos.sort((a, b) => compararDeterministico(a, b, tarefasExecutandoAnterior, cpuAtual));

  const primeira = candidatos[0];
  const empatadasNoTopo = candidatos.filter(
    t => compararDeterministico(primeira, t, tarefasExecutandoAnterior, cpuAtual) === 0
  );

  let escolhida = primeira;

  if (empatadasNoTopo.length > 1) {
    const indiceSorteado = Math.floor(Math.random() * empatadasNoTopo.length);
    escolhida = empatadasNoTopo[indiceSorteado];
    eventosGantt.push({ tick: tickAtual, taskId: escolhida.id, tipo: "SORTEIO" });
    log(`SORTEIO (Req. 4.3): Empate entre [${empatadasNoTopo.map(t => t.id).join(", ")}] -> '${escolhida.id}' escolhida para CPU ${cpuAtual + 1}.`);
  }

  const idxRemover = candidatos.findIndex(t => t.id === escolhida.id);
  candidatos.splice(idxRemover, 1);

  return escolhida;
}

// ============================================================================
// PARTE 5: MOTOR DE SIMULAÇÃO POR TICKS (PERIÓDICAS, SERVIDORES E APERIÓDICAS)
// ============================================================================

const MAX_SNAPSHOTS = 500;

function salvarSnapshot() {
  const snapshot = {
    tickAtual: configSistema.tickAtual,
    algoritmo: configSistema.algoritmo,
    quantum: configSistema.quantum,
    politicaAperiodica: configSistema.politicaAperiodica,
    tarefas: configSistema.tarefas.map(t => ({
      id: t.id,
      estado: t.estado,
      prazo: t.prazo,
      tempoRestanteCPU: t.tempoRestanteCPU,
      inicioCicloAtual: t.inicioCicloAtual,
      proximoIngresso: t.proximoIngresso,
      deadlineAtual: t.deadlineAtual,
      deadlinePerdidoRegistrado: t.deadlinePerdidoRegistrado,
      execucoesConcluidas: t.execucoesConcluidas,
      cpuAtual: t.cpuAtual,
      ticksExecutadosContinuos: t.ticksExecutadosContinuos,
      sofreuPreempcaoQuantum: t.sofreuPreempcaoQuantum,
      indiceProximaChegada: t.indiceProximaChegada,
      filaInstanciasEsporadica: t.filaInstanciasEsporadica.map(item => ({ ...item })),
      capacidadeRestante: t.capacidadeRestante,
      ssReposicoesPendentes: t.ssReposicoesPendentes.map(item => ({ ...item })),
      ssInicioRajada: t.ssInicioRajada,
      ssConsumoAtual: t.ssConsumoAtual
    })),
    ganttLength: historicoExecucaoGantt.length,
    eventosLength: eventosGantt.length
  };

  if (historicoEstados.length >= MAX_SNAPSHOTS) {
    historicoEstados.shift();
  }
  historicoEstados.push(snapshot);

  const btnBack = document.getElementById('btnBack');
  if (btnBack && btnBack.disabled) btnBack.disabled = false;
}

function avancarTick(renderizar = true) {
  const deveRenderizar = (renderizar !== false);

  if (todasTarefasConcluidas()) {
    log(`Simulação Concluída! Todas as tarefas finalizaram suas execuções.`);
    if (deveRenderizar) desenharGantt();
    return;
  }

  salvarSnapshot();
  const tick = configSistema.tickAtual;
  log(`--- TICK ${tick} ---`);

  // 1. Identifica quais tarefas/servidores executaram no tick anterior em cada CPU (busca reversa O(1))
  const tarefasExecutandoAnterior = new Array(configSistema.qtdCpus).fill(null);
  if (tick > 0) {
    for (let i = historicoExecucaoGantt.length - 1; i >= 0; i--) {
      const h = historicoExecucaoGantt[i];
      if (h.tick < tick - 1) break;
      if (h.tick === tick - 1 && h.cpu !== null && h.cpu !== undefined && h.taskId !== null && !h.viaServidor) {
        const taskAnterior = configSistema.tarefas.find(t => t.id === h.taskId);
        if (taskAnterior && (taskAnterior.estado === "PRONTA" || taskAnterior.estado === "EXECUTANDO")) {
          tarefasExecutandoAnterior[h.cpu] = taskAnterior;
        }
      }
    }
  }

  // 2. Atualiza estados, ativações, recargas de servidores e deadlines
  configSistema.tarefas.forEach(t => {
    // --- A) TAREFAS PERIÓDICAS ---
    if (t.tipoTarefa === "PERIODICA") {
      if (t.execucoesConcluidas >= 10) {
        t.estado = "CONCLUIDA";
        return;
      }

      if (t.estado === "AGUARDANDO_INGRESSO" && tick >= t.ingresso) {
        t.estado = "PRONTA";
        t.tempoRestanteCPU = t.duracao;
        t.inicioCicloAtual = tick;
        t.deadlineAtual = tick + t.prazo;
        t.deadlinePerdidoRegistrado = false;
        t.sofreuPreempcaoQuantum = false;
        eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
        eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
        log(`Periódica '${t.id}' INGRESSOU (Deadline: ${t.deadlineAtual}).`);
      }

      if (t.estado === "ESPERANDO_PERIODO" && tick >= t.proximoIngresso) {
        t.estado = "PRONTA";
        t.tempoRestanteCPU = t.duracao;
        t.inicioCicloAtual = tick;
        t.deadlineAtual = tick + t.prazo;
        t.deadlinePerdidoRegistrado = false;
        t.ticksExecutadosContinuos = 0;
        t.sofreuPreempcaoQuantum = false;
        eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
        eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
        log(`Periódica '${t.id}' REATIVADA (Deadline: ${t.deadlineAtual}).`);
      }
    }

    // --- B) TAREFAS APERIÓDICAS (período === 0 - Req. 1.2) ---
    if (t.tipoTarefa === "APERIODICA") {
      if (t.estado === "AGUARDANDO_INGRESSO" && tick >= t.ingresso) {
        t.estado = "PRONTA";
        t.tempoRestanteCPU = t.duracao;
        t.inicioCicloAtual = tick;
        t.deadlineAtual = tick + t.prazo;
        t.deadlinePerdidoRegistrado = false;
        eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
        eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
        log(`Aperiódica '${t.id}' CHEGOU na fila global (Duração: ${t.duracao}, Deadline: ${t.deadlineAtual}).`);
      }
    }

    // --- C) TAREFAS ESPORÁDICAS (período < 0 - Req. 1.3) ---
    if (t.tipoTarefa === "ESPORADICA") {
      while (t.indiceProximaChegada < t.instantesChegadaAbsolutos.length &&
             tick >= t.instantesChegadaAbsolutos[t.indiceProximaChegada]) {
        const instanteChegada = t.instantesChegadaAbsolutos[t.indiceProximaChegada];
        t.indiceProximaChegada++;
        const novoDeadline = instanteChegada + t.prazo;

        eventosGantt.push({ tick: instanteChegada, taskId: t.id, tipo: "INGRESSO" });
        eventosGantt.push({ tick: novoDeadline, taskId: t.id, tipo: "DEADLINE" });

        if (t.estado === "AGUARDANDO_INGRESSO" || t.estado === "ESPERANDO_PERIODO") {
          t.estado = "PRONTA";
          t.tempoRestanteCPU = t.duracao;
          t.inicioCicloAtual = instanteChegada;
          t.deadlineAtual = novoDeadline;
          t.deadlinePerdidoRegistrado = false;
          log(`Esporádica '${t.id}' ATIVADA (Ocorrência ${t.indiceProximaChegada}/${t.instantesChegadaAbsolutos.length}, Deadline: ${t.deadlineAtual}).`);
        } else {
          t.filaInstanciasEsporadica.push({ chegada: instanteChegada, deadline: novoDeadline });
          log(`Esporádica '${t.id}' enfileirou nova ocorrência (Deadline: ${novoDeadline}).`);
        }
      }
    }

    // --- D) SERVIDORES (BSxx, PSxx, DSxx, SSxx - Req. 2 e 2.1) ---
    if (t.tipoTarefa === "SERVIDOR" && t.estado !== "SUSPENSA") {
      if (t.tipoServidor === "BS") {
        if (tick >= t.ingresso) {
          t.estado = "PRONTA";
        }
      } else if (t.tipoServidor === "PS" || t.tipoServidor === "DS") {
        // Polling Server (PS) e Deferrable Server (DS): recarregam capacidade C_s a cada período T_s
        if ((t.estado === "AGUARDANDO_INGRESSO" && tick >= t.ingresso) ||
            (tick > t.ingresso && tick >= t.proximoIngresso)) {
          t.capacidadeRestante = t.capacidadeMaxima;
          t.inicioCicloAtual = tick;
          t.deadlineAtual = tick + t.prazo;
          t.proximoIngresso = tick + t.periodo;
          t.estado = "PRONTA";
          t.ticksExecutadosContinuos = 0;
          eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
          eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
          log(`Servidor ${t.id} (${t.tipoServidor}) RECARREGADO: Capacidade=${t.capacidadeRestante}, Deadline=${t.deadlineAtual}.`);
        }
      } else if (t.tipoServidor === "SS") {
        // Sporadic Server (SS): inicia com C_s no ingresso e repõe cada parcela q exatamente em t_inicio + T_s
        if (t.estado === "AGUARDANDO_INGRESSO" && tick >= t.ingresso) {
          t.capacidadeRestante = t.capacidadeMaxima;
          t.inicioCicloAtual = tick;
          t.deadlineAtual = tick + t.prazo;
          t.estado = "PRONTA";
          eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
          eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
          log(`Sporadic Server ${t.id} INICIALIZADO: Capacidade=${t.capacidadeRestante}, Deadline=${t.deadlineAtual}.`);
        } else if (tick > t.ingresso) {
          const prontasParaRepor = t.ssReposicoesPendentes.filter(r => r.tickReposicao <= tick);
          if (prontasParaRepor.length > 0) {
            const somaReposta = prontasParaRepor.reduce((acc, r) => acc + r.quantidade, 0);
            t.ssReposicoesPendentes = t.ssReposicoesPendentes.filter(r => r.tickReposicao > tick);
            t.capacidadeRestante = Math.min(t.capacidadeMaxima, t.capacidadeRestante + somaReposta);
            if (t.ssInicioRajada === null) {
              t.inicioCicloAtual = tick;
              t.deadlineAtual = tick + t.prazo;
            }
            t.estado = "PRONTA";
            log(`Sporadic Server ${t.id} REPÔS +${somaReposta} de capacidade (Disponível: ${t.capacidadeRestante}/${t.capacidadeMaxima}).`);
          }
        }
      }
    }

    // --- E) VERIFICAÇÃO DE DEADLINE MISS (Periódicas, Aperiódicas e Esporádicas) ---
    if (t.tipoTarefa !== "SERVIDOR" &&
        (t.estado === "PRONTA" || t.estado === "EXECUTANDO") &&
        tick >= t.deadlineAtual && !t.deadlinePerdidoRegistrado) {
      t.deadlinePerdidoRegistrado = true;
      log(`ALERTA: Tarefa '${t.id}' (${t.tipoTarefa}) perdeu o prazo (Deadline Missed no tick ${tick})!`);
      eventosGantt.push({ tick: tick, taskId: t.id, tipo: "DEADLINE_MISS" });
    }

    // Registra tarefas/servidores suspensos manualmente pelo usuário (Req. 2.1)
    if (t.estado === "SUSPENSA") {
      historicoExecucaoGantt.push({ tick: tick, cpu: null, taskId: t.id, estado: "SUSPENSA" });
    }
  });

  // 3. Verifica preempção por expiração de Quantum (Tempo Compartilhado)
  if (configSistema.quantum > 0) {
    configSistema.tarefas.forEach(t => {
      if ((t.tipoTarefa === "PERIODICA" || t.tipoTarefa === "SERVIDOR") &&
          t.estado === "EXECUTANDO" &&
          t.ticksExecutadosContinuos >= configSistema.quantum) {
        const aindaTemTrabalho = (t.tipoTarefa === "PERIODICA" && t.tempoRestanteCPU > 0) ||
                                 (t.tipoTarefa === "SERVIDOR" && (t.tipoServidor === "BS" || t.capacidadeRestante > 0));
        if (aindaTemTrabalho) {
          log(`QUANTUM EXPIRADO: '${t.id}' sofreu preempção após ${configSistema.quantum} ticks.`);
          t.estado = "PRONTA";
          t.ticksExecutadosContinuos = 0;
          t.sofreuPreempcaoQuantum = true;
        }
      }
    });
  }

  // 4. Monta a Fila Global de Tarefas Aperiódicas e Esporádicas prontas (Req. 2.2)
  const politicaFn = PoliticasAperiodicas[configSistema.politicaAperiodica].comparar;
  let filaAperiodicaGlobal = configSistema.tarefas
    .filter(t => (t.tipoTarefa === "APERIODICA" || t.tipoTarefa === "ESPORADICA") &&
                 (t.estado === "PRONTA" || t.estado === "EXECUTANDO"))
    .sort(politicaFn);

  // Reseta estado visual de aperiódicas/esporádicas que estavam executando no tick anterior para PRONTA
  filaAperiodicaGlobal.forEach(t => {
    t.estado = "PRONTA";
    t.cpuAtual = -1;
  });

  // Regra específica do Polling Server (PSxx): se está no momento de polling/ativo e a fila aperiódica está vazia,
  // o PS descarta sua capacidade restante até o próximo período.
  configSistema.tarefas.forEach(s => {
    if (s.tipoTarefa === "SERVIDOR" && s.tipoServidor === "PS" &&
        s.estado !== "SUSPENSA" && s.capacidadeRestante > 0 &&
        filaAperiodicaGlobal.length === 0) {
      log(`Polling Server '${s.id}' descartou capacidade restante (${s.capacidadeRestante}) pois a fila aperiódica estava vazia.`);
      s.capacidadeRestante = 0;
      s.estado = "ESPERANDO_PERIODO";
      s.ticksExecutadosContinuos = 0;
    }
  });

  // 5. Monta a Fila de Candidatos à CPU (Periódicas prontas + Servidores elegíveis com trabalho pendente)
  let candidatosCPU = configSistema.tarefas.filter(t => {
    if (t.tipoTarefa === "PERIODICA") {
      return t.estado === "PRONTA" || t.estado === "EXECUTANDO";
    }
    if (t.tipoTarefa === "SERVIDOR" && t.estado !== "SUSPENSA" && tick >= t.ingresso) {
      if (filaAperiodicaGlobal.length === 0) return false;
      if (t.tipoServidor === "BS") return true;
      return t.capacidadeRestante > 0;
    }
    return false;
  });

  configSistema.tarefas.forEach(t => { t.cpuAtual = -1; });
  const servidoresExecutadosNesteTick = new Set();

  // 6. Aloca tarefas/servidores nas CPUs disponíveis (Req. 1.2 e 2.2)
  for (let cpu = 0; cpu < configSistema.qtdCpus; cpu++) {
    // Se a fila global aperiódica esvaziou após outra CPU alocar um servidor, remove os servidores restantes
    if (filaAperiodicaGlobal.length === 0) {
      candidatosCPU = candidatosCPU.filter(c => c.tipoTarefa !== "SERVIDOR");
    }

    if (candidatosCPU.length === 0) {
      log(`CPU ${cpu + 1}: Desligada / Ociosa no tick ${tick}.`);
      historicoExecucaoGantt.push({ tick: tick, cpu: cpu, taskId: null, estado: "OCIOSA" });
      continue;
    }

    const escolhida = selecionarProximaTarefa(candidatosCPU, tarefasExecutandoAnterior, cpu, tick);
    escolhida.estado = "EXECUTANDO";
    escolhida.cpuAtual = cpu;
    escolhida.ticksExecutadosContinuos++;
    escolhida.sofreuPreempcaoQuantum = false;

    if (escolhida.tipoTarefa === "PERIODICA") {
      log(`CPU ${cpu + 1}: Executando Periódica '${escolhida.id}' (Restante: ${escolhida.tempoRestanteCPU}, Deadline: ${escolhida.deadlineAtual}).`);

      historicoExecucaoGantt.push({
        tick: tick,
        cpu: cpu,
        taskId: escolhida.id,
        cor: escolhida.cor,
        estado: "EXECUTANDO",
        tipoTarefa: "PERIODICA"
      });

      escolhida.tempoRestanteCPU--;
      if (escolhida.tempoRestanteCPU <= 0) {
        escolhida.execucoesConcluidas++;
        escolhida.ticksExecutadosContinuos = 0;
        eventosGantt.push({ tick: tick + 1, taskId: escolhida.id, tipo: "CONCLUSAO" });
        log(`Periódica '${escolhida.id}' CONCLUIU a execução ${escolhida.execucoesConcluidas}/10.`);

        if (escolhida.execucoesConcluidas >= 10) {
          escolhida.estado = "CONCLUIDA";
        } else {
          escolhida.estado = "ESPERANDO_PERIODO";
          escolhida.proximoIngresso += escolhida.periodo;
        }
      }
    } else if (escolhida.tipoTarefa === "SERVIDOR") {
      // Req. 2.2: Servidor retira uma tarefa da fila global aperiódica/esporádica, tornando-a inacessível aos demais servidores
      const tarefaAtendida = filaAperiodicaGlobal.shift();
      servidoresExecutadosNesteTick.add(escolhida.id);

      tarefaAtendida.estado = "EXECUTANDO";
      tarefaAtendida.cpuAtual = cpu;

      log(`CPU ${cpu + 1}: Servidor '${escolhida.id}' (${escolhida.tipoServidor}) atendendo '${tarefaAtendida.id}' (${tarefaAtendida.tipoTarefa}, Restante: ${tarefaAtendida.tempoRestanteCPU}).`);

      // Registra a execução na linha do Servidor (padrão hachurado + etiqueta legível - Req. 4)
      historicoExecucaoGantt.push({
        tick: tick,
        cpu: cpu,
        taskId: escolhida.id,
        cor: escolhida.cor,
        estado: "EXECUTANDO",
        tipoTarefa: "SERVIDOR",
        tarefaAtendidaId: tarefaAtendida.id
      });

      // Registra a execução na linha da Tarefa Aperiódica/Esporádica (borda dupla - Req. 4)
      historicoExecucaoGantt.push({
        tick: tick,
        cpu: cpu,
        taskId: tarefaAtendida.id,
        cor: tarefaAtendida.cor,
        estado: "EXECUTANDO",
        tipoTarefa: tarefaAtendida.tipoTarefa,
        viaServidor: escolhida.id
      });

      // Consome 1 tick da tarefa aperiódica/esporádica
      tarefaAtendida.tempoRestanteCPU--;
      if (tarefaAtendida.tempoRestanteCPU <= 0) {
        tarefaAtendida.execucoesConcluidas++;
        eventosGantt.push({ tick: tick + 1, taskId: tarefaAtendida.id, tipo: "CONCLUSAO" });
        log(`${tarefaAtendida.tipoTarefa} '${tarefaAtendida.id}' CONCLUIU execução via servidor '${escolhida.id}'.`);

        if (tarefaAtendida.tipoTarefa === "APERIODICA") {
          tarefaAtendida.estado = "CONCLUIDA";
        } else if (tarefaAtendida.tipoTarefa === "ESPORADICA") {
          if (tarefaAtendida.filaInstanciasEsporadica.length > 0) {
            const prox = tarefaAtendida.filaInstanciasEsporadica.shift();
            tarefaAtendida.estado = "PRONTA";
            tarefaAtendida.tempoRestanteCPU = tarefaAtendida.duracao;
            tarefaAtendida.inicioCicloAtual = prox.chegada;
            tarefaAtendida.deadlineAtual = prox.deadline;
            tarefaAtendida.deadlinePerdidoRegistrado = false;
          } else if (tarefaAtendida.indiceProximaChegada < tarefaAtendida.instantesChegadaAbsolutos.length) {
            tarefaAtendida.estado = "ESPERANDO_PERIODO";
          } else {
            tarefaAtendida.estado = "CONCLUIDA";
          }
        }
      } else {
        // Ainda falta CPU para esta tarefa aperiódica/esporádica; permanece PRONTA para os próximos ticks
        tarefaAtendida.estado = "PRONTA";
      }

      // Consome 1 tick de capacidade do Servidor (exceto Background Server que usa tempo livre)
      if (escolhida.tipoServidor !== "BS") {
        escolhida.capacidadeRestante--;

        if (escolhida.tipoServidor === "SS") {
          if (escolhida.ssInicioRajada === null) {
            escolhida.ssInicioRajada = tick;
          }
          escolhida.ssConsumoAtual++;
        }

        if (escolhida.capacidadeRestante <= 0) {
          log(`Servidor '${escolhida.id}' (${escolhida.tipoServidor}) esgotou sua capacidade no tick ${tick}.`);
          if (escolhida.tipoServidor === "SS" && escolhida.ssConsumoAtual > 0) {
            escolhida.ssReposicoesPendentes.push({
              tickReposicao: escolhida.ssInicioRajada + escolhida.periodo,
              quantidade: escolhida.ssConsumoAtual
            });
            escolhida.ssInicioRajada = null;
            escolhida.ssConsumoAtual = 0;
          }
          escolhida.estado = "ESPERANDO_PERIODO";
          escolhida.ticksExecutadosContinuos = 0;
        } else {
          escolhida.estado = "PRONTA";
        }
      } else {
        escolhida.estado = "PRONTA";
      }
    }
  }

  // 7. Para Sporadic Servers (SS) que estavam em rajada ativa e pararam neste tick (preempção ou fila vazia), agenda reposição
  configSistema.tarefas.forEach(s => {
    if (s.tipoTarefa === "SERVIDOR" && s.tipoServidor === "SS" &&
        !servidoresExecutadosNesteTick.has(s.id) && s.ssConsumoAtual > 0) {
      s.ssReposicoesPendentes.push({
        tickReposicao: s.ssInicioRajada + s.periodo,
        quantidade: s.ssConsumoAtual
      });
      log(`Sporadic Server '${s.id}' agendou reposição de +${s.ssConsumoAtual} para o tick ${s.ssInicioRajada + s.periodo}.`);
      s.ssInicioRajada = null;
      s.ssConsumoAtual = 0;
    }
  });

  configSistema.tickAtual++;

  if (deveRenderizar) {
    atualizarDropdownTarefas();
    atualizarMetricasCPUs();
    desenharGantt();
  }
}

function retrocederTick() {
  if (historicoEstados.length === 0) return;

  const ultimoEstado = historicoEstados.pop();
  configSistema.tickAtual = ultimoEstado.tickAtual;
  configSistema.algoritmo = ultimoEstado.algoritmo;
  configSistema.quantum = ultimoEstado.quantum;
  configSistema.politicaAperiodica = ultimoEstado.politicaAperiodica;

  // Restaura os históricos em O(1) truncando apenas o que foi adicionado depois
  historicoExecucaoGantt.length = ultimoEstado.ganttLength;
  eventosGantt.length = ultimoEstado.eventosLength;

  // Remove tarefas criadas dinamicamente após o snapshot salvo
  const idsSalvos = new Set(ultimoEstado.tarefas.map(t => t.id));
  configSistema.tarefas = configSistema.tarefas.filter(t => idsSalvos.has(t.id));

  ultimoEstado.tarefas.forEach(tSalva => {
    const tAtual = configSistema.tarefas.find(t => t.id === tSalva.id);
    if (tAtual) {
      Object.assign(tAtual, tSalva);
    }
  });

  log(`<<< Retrocedido para o TICK ${configSistema.tickAtual}`);
  if (historicoEstados.length === 0) document.getElementById('btnBack').disabled = true;

  atualizarCamposGlobaisGUI();
  atualizarDropdownTarefas();
  atualizarMetricasCPUs();
  desenharGantt();
}

function sistemaSemProgressoPossivel() {
  const tarefasReais = configSistema.tarefas.filter(t => t.tipoTarefa !== "SERVIDOR");
  const pendentes = tarefasReais.filter(t => {
    if (t.tipoTarefa === "PERIODICA") return t.execucoesConcluidas < 10;
    if (t.tipoTarefa === "APERIODICA") return t.estado !== "CONCLUIDA";
    if (t.tipoTarefa === "ESPORADICA") return !(t.estado === "CONCLUIDA" && t.indiceProximaChegada >= t.instantesChegadaAbsolutos.length);
    return false;
  });

  if (pendentes.length === 0) return false;

  // Todas as tarefas restantes foram suspensas manualmente
  if (!pendentes.some(t => t.estado !== "SUSPENSA")) return true;

  // Só restam aperiódicas/esporádicas ativas, mas todos os servidores estão suspensos
  const existePeriodicaAtiva = pendentes.some(t => t.tipoTarefa === "PERIODICA" && t.estado !== "SUSPENSA");
  if (!existePeriodicaAtiva) {
    const existeServidorAtivo = configSistema.tarefas.some(
      t => t.tipoTarefa === "SERVIDOR" && t.estado !== "SUSPENSA"
    );
    if (!existeServidorAtivo) return true;
  }

  return false;
}

function executarTudo() {
  const maiorPeriodo = configSistema.tarefas.reduce((max, t) => Math.max(max, Math.abs(t.periodo) || 10), 10);
  const maxEventoEsp = configSistema.tarefas.reduce((max, t) => {
    const ultimo = t.instantesChegadaAbsolutos.length > 0 ? t.instantesChegadaAbsolutos[t.instantesChegadaAbsolutos.length - 1] : 0;
    return Math.max(max, ultimo + t.prazo);
  }, 0);
  const limiteSeguranca = Math.max(10000, maiorPeriodo * 25, maxEventoEsp + 500);
  let passos = 0;
  let interrompidoPorBloqueio = false;

  modoBatchLog = true;
  try {
    while (!todasTarefasConcluidas() && passos < limiteSeguranca) {
      if (sistemaSemProgressoPossivel()) {
        interrompidoPorBloqueio = true;
        break;
      }
      avancarTick(false);
      passos++;
    }

    if (todasTarefasConcluidas()) {
      log(`Execução completa finalizada no tick ${configSistema.tickAtual}!`);
    } else if (interrompidoPorBloqueio) {
      log(`AVISO: Execução interrompida no tick ${configSistema.tickAtual} — tarefas ou servidores restantes estão SUSPENSOS.`);
    } else {
      log(`AVISO: Simulação interrompida no limite de segurança (${limiteSeguranca} ticks).`);
    }
  } finally {
    descarregarBufferLog();
  }

  atualizarDropdownTarefas();
  atualizarMetricasCPUs();
  desenharGantt();
}

function todasTarefasConcluidas() {
  const tarefasReais = configSistema.tarefas.filter(t => t.tipoTarefa !== "SERVIDOR");
  if (tarefasReais.length === 0) return true;

  return tarefasReais.every(t => {
    if (t.tipoTarefa === "PERIODICA") return t.execucoesConcluidas >= 10;
    if (t.tipoTarefa === "APERIODICA") return t.estado === "CONCLUIDA";
    if (t.tipoTarefa === "ESPORADICA") return t.estado === "CONCLUIDA" && t.indiceProximaChegada >= t.instantesChegadaAbsolutos.length;
    return true;
  });
}

// ============================================================================
// PARTE 6: VISUALIZAÇÃO NO GANTT (PADRÕES DISTINTOS E ALTA LEGIBILIDADE)
// ============================================================================

function atualizarMetricasCPUs() {
  const container = document.getElementById('cpuMetricsContainer');
  container.innerHTML = "";

  const totalTicks = configSistema.tickAtual;

  for (let cpu = 0; cpu < configSistema.qtdCpus; cpu++) {
    const ticksOciosa = historicoExecucaoGantt.filter(h => h.cpu === cpu && h.estado === "OCIOSA").length;
    const ticksAtiva = totalTicks - ticksOciosa;
    const pctOciosa = totalTicks > 0 ? ((ticksOciosa / totalTicks) * 100).toFixed(1) : "0.0";

    const card = document.createElement('div');
    card.className = "cpu-card";
    card.innerHTML = `
      <strong>CPU ${cpu + 1}:</strong><br>
      • Tempo Ativa: <b>${ticksAtiva} ticks</b><br>
      • Tempo Desligada (OFF): <b>${ticksOciosa} ticks (${pctOciosa}%)</b>
    `;
    container.appendChild(card);
  }
}

// Helper para preencher um retângulo com listras diagonais limpas (padrão visual dos Servidores - Req. 4)
function preencherHachuradoDiagonal(ctx, x, y, w, h, corFundo) {
  ctx.save();
  ctx.fillStyle = corFundo;
  ctx.fillRect(x, y, w, h);

  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
  ctx.lineWidth = 2.5;
  for (let offset = -h; offset < w + h; offset += 7) {
    ctx.beginPath();
    ctx.moveTo(x + offset, y + h);
    ctx.lineTo(x + offset + h, y);
    ctx.stroke();
  }

  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 1.4;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

function desenharRetanguloArredondado(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function desenharGantt() {
  const canvas = document.getElementById('ganttCanvas');
  const ctx = canvas.getContext('2d');
  const tarefas = configSistema.tarefas;

  if (tarefas.length === 0) return;

  const maxEventoVisivel = eventosGantt.reduce((max, ev) => {
    if (ev.tipo === "DEADLINE" && ev.tick <= configSistema.tickAtual + 15) {
      return Math.max(max, ev.tick);
    }
    return ev.tick <= configSistema.tickAtual + 1 ? Math.max(max, ev.tick) : max;
  }, 0);

  const totalTicks = Math.max(configSistema.tickAtual + 2, maxEventoVisivel + 1, 20);
  const MAX_CANVAS_WIDTH = 16000; // Seguro em Chrome, Firefox, Edge e Safari
  const cellHeight = 42;
  const marginLeft = 120;
  const marginTop = 45;
  const numCpus = configSistema.qtdCpus;
  const larguraDisponivel = MAX_CANVAS_WIDTH - marginLeft - 30;

  // Compacta cellWidth se necessário e usa janela deslizante se ainda exceder o limite seguro
  let cellWidth = 52;
  let tickInicio = 0;
  let ticksExibidos = totalTicks;

  if (totalTicks * cellWidth > larguraDisponivel) {
    cellWidth = Math.max(30, Math.floor(larguraDisponivel / totalTicks));
    if (totalTicks * cellWidth > larguraDisponivel) {
      ticksExibidos = Math.floor(larguraDisponivel / cellWidth);
      tickInicio = Math.max(0, totalTicks - ticksExibidos);
    }
  }
  const tickFim = tickInicio + ticksExibidos;

  const alturaTarefas = tarefas.length * cellHeight;
  const alturaCPUs = numCpus * cellHeight;
  const marginBottom = 95;

  canvas.width = marginLeft + ticksExibidos * cellWidth + 30;
  canvas.height = marginTop + alturaTarefas + 35 + alturaCPUs + marginBottom;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (tickInicio > 0) {
    ctx.fillStyle = "#b45309";
    ctx.font = "bold 11px Arial";
    ctx.textAlign = "left";
    ctx.fillText(`Janela: ticks ${tickInicio}–${tickFim} (limite de largura)`, 10, 18);
  }

  // 1. Eixo X (Instantes de Tempo / Ticks)
  ctx.fillStyle = "#333333";
  ctx.font = "12px Arial";
  ctx.textAlign = "center";
  for (let i = 0; i <= ticksExibidos; i++) {
    const t = tickInicio + i;
    const x = marginLeft + i * cellWidth;
    ctx.fillText(t.toString(), x, marginTop - 12);

    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, marginTop);
    ctx.lineTo(x, marginTop + alturaTarefas + 35 + alturaCPUs);
    ctx.stroke();
  }

  // 2. Eixo Y - Tarefas e Servidores (Req. 2.5: menor ID mais próximo do eixo X)
  const tarefasOrdenadasGantt = [...tarefas].sort((a, b) => compararIds(a.id, b.id));
  const indiceTarefaMap = new Map(tarefasOrdenadasGantt.map((t, idx) => [t.id, idx]));

  tarefasOrdenadasGantt.forEach((task, index) => {
    const linhaVisual = (tarefasOrdenadasGantt.length - 1) - index;
    const y = marginTop + linhaVisual * cellHeight;

    ctx.fillStyle = "#000000";
    ctx.font = "bold 11.5px Arial";
    ctx.textAlign = "right";
    const sufixo = task.tipoTarefa === "SERVIDOR" ? ` [${task.tipoServidor}]` :
                   task.tipoTarefa === "APERIODICA" ? " [Ap]" :
                   task.tipoTarefa === "ESPORADICA" ? " [Esp]" : "";
    ctx.fillText(`${task.id}${sufixo}`, marginLeft - 10, y + cellHeight / 2 + 4);

    ctx.strokeStyle = "#cccccc";
    ctx.lineWidth = 1;
    ctx.strokeRect(marginLeft, y, ticksExibidos * cellWidth, cellHeight);
  });

  // 3. Eixo Y - Processadores
  const yInicioCPUs = marginTop + alturaTarefas + 30;
  ctx.fillStyle = "#555555";
  ctx.font = "bold 11px Arial";
  ctx.textAlign = "left";
  ctx.fillText("--- STATUS DAS CPUS ---", 10, yInicioCPUs - 10);

  for (let c = 0; c < numCpus; c++) {
    const yCpu = yInicioCPUs + c * cellHeight;
    ctx.fillStyle = "#000000";
    ctx.font = "bold 12px Arial";
    ctx.textAlign = "right";
    ctx.fillText(`CPU ${c + 1}`, marginLeft - 10, yCpu + cellHeight / 2 + 4);

    ctx.strokeStyle = "#aaaaaa";
    ctx.strokeRect(marginLeft, yCpu, ticksExibidos * cellWidth, cellHeight);
  }

  // 4. Desenho dos blocos diferenciados por tipo (Req. 2.1 e Req. 4 - Projeto B)
  const padPill = cellWidth >= 42 ? 5 : 2;
  historicoExecucaoGantt.forEach(item => {
    if (item.tick < tickInicio || item.tick >= tickFim) return;
    const x = marginLeft + (item.tick - tickInicio) * cellWidth;

    if (item.taskId !== null && item.taskId !== undefined) {
      const taskIndex = indiceTarefaMap.get(item.taskId);
      if (taskIndex !== undefined) {
        const linhaVisual = (tarefasOrdenadasGantt.length - 1) - taskIndex;
        const yTask = marginTop + linhaVisual * cellHeight;

        if (item.estado === "EXECUTANDO") {
          if (item.tipoTarefa === "SERVIDOR") {
            const boxX = x + 2;
            const boxY = yTask + 5;
            const boxW = cellWidth - 4;
            const boxH = cellHeight - 10;

            preencherHachuradoDiagonal(ctx, boxX, boxY, boxW, boxH, item.cor || "#d97706");

            const pillW = boxW - padPill * 2;
            const pillH = boxH - 8;
            const pillX = boxX + padPill;
            const pillY = boxY + 4;

            ctx.save();
            desenharRetanguloArredondado(ctx, pillX, pillY, pillW, pillH, 4);
            ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
            ctx.fill();
            ctx.strokeStyle = "#111827";
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.fillStyle = "#000000";
            ctx.textAlign = "center";
            ctx.font = "bold 8.5px Arial";
            ctx.fillText(`C${item.cpu + 1}`, x + cellWidth / 2, pillY + 10, pillW - 4);
            ctx.font = "bold 9px Arial";
            ctx.fillText(`${item.tarefaAtendidaId}`, x + cellWidth / 2, pillY + 20, pillW - 4);
            ctx.restore();
          } else if (item.tipoTarefa === "APERIODICA" || item.tipoTarefa === "ESPORADICA") {
            ctx.fillStyle = item.cor || "#9333ea";
            ctx.fillRect(x + 2, yTask + 6, cellWidth - 4, cellHeight - 12);
            ctx.strokeStyle = "#000000";
            ctx.lineWidth = 2.2;
            ctx.strokeRect(x + 2, yTask + 6, cellWidth - 4, cellHeight - 12);

            ctx.fillStyle = "#ffffff";
            ctx.font = "bold 10px Arial";
            ctx.textAlign = "center";
            ctx.fillText(`C${item.cpu + 1}`, x + cellWidth / 2, yTask + cellHeight / 2 + 4);
          } else {
            ctx.fillStyle = item.cor || "#333333";
            ctx.fillRect(x + 2, yTask + 6, cellWidth - 4, cellHeight - 12);

            ctx.fillStyle = "#ffffff";
            ctx.font = "bold 10px Arial";
            ctx.textAlign = "center";
            ctx.fillText(`C${item.cpu + 1}`, x + cellWidth / 2, yTask + cellHeight / 2 + 4);
          }
        } else if (item.estado === "SUSPENSA") {
          ctx.fillStyle = "#000000";
          for (let px = x + 5; px < x + cellWidth - 5; px += 5) {
            for (let py = yTask + 8; py < yTask + cellHeight - 8; py += 5) {
              ctx.fillRect(px, py, 2, 2);
            }
          }
        }
      }
    }

    if (item.cpu !== null && item.cpu !== undefined && !item.viaServidor) {
      const yCpu = yInicioCPUs + item.cpu * cellHeight;

      if (item.estado === "OCIOSA") {
        ctx.fillStyle = "#6c757d";
        ctx.fillRect(x + 2, yCpu + 5, cellWidth - 4, cellHeight - 10);

        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 9.5px Arial";
        ctx.textAlign = "center";
        ctx.fillText("OFF", x + cellWidth / 2, yCpu + cellHeight / 2 + 3.5);
      } else if (item.estado === "EXECUTANDO") {
        ctx.fillStyle = "#28a745";
        ctx.fillRect(x + 2, yCpu + 5, cellWidth - 4, cellHeight - 10);

        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        if (item.tarefaAtendidaId) {
          ctx.font = "bold 9px Arial";
          ctx.fillText(item.taskId, x + cellWidth / 2, yCpu + cellHeight / 2 - 2, cellWidth - 6);
          ctx.font = "8.5px Arial";
          ctx.fillText(`→${item.tarefaAtendidaId}`, x + cellWidth / 2, yCpu + cellHeight / 2 + 9, cellWidth - 6);
        } else {
          ctx.font = "bold 10px Arial";
          ctx.fillText(item.taskId, x + cellWidth / 2, yCpu + cellHeight / 2 + 3.5, cellWidth - 6);
        }
      }
    }
  });

  const desenharSimboloPreto = (texto, posX, posY, fonte) => {
    ctx.save();
    ctx.font = fonte;
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.strokeText(texto, posX, posY);
    ctx.fillStyle = "#000000";
    ctx.fillText(texto, posX, posY);
    ctx.restore();
  };

  // 5. Desenho dos eventos nos instantes exatos, todos em preto
  eventosGantt.forEach(ev => {
    if (ev.tick < tickInicio || ev.tick > tickFim) return;
    if (ev.tipo !== "DEADLINE" && ev.tick > configSistema.tickAtual + 1) return;

    const taskIndex = indiceTarefaMap.get(ev.taskId);
    if (taskIndex === undefined) return;

    const linhaVisual = (tarefasOrdenadasGantt.length - 1) - taskIndex;
    const x = marginLeft + (ev.tick - tickInicio) * cellWidth;
    const y = marginTop + linhaVisual * cellHeight;

    if (ev.tipo === "DEADLINE") {
      desenharSimboloPreto("↓", x, y + 11, "bold 13px Arial");
    } else if (ev.tipo === "INGRESSO") {
      desenharSimboloPreto("↑", x, y + cellHeight - 2, "bold 13px Arial");
    } else if (ev.tipo === "CONCLUSAO") {
      desenharSimboloPreto("★", x - 7, y + 11, "bold 11px Arial");
    } else if (ev.tipo === "DEADLINE_MISS") {
      desenharSimboloPreto("✕", x, y + cellHeight / 2 + 4, "bold 13px Arial");
    } else if (ev.tipo === "SORTEIO") {
      desenharSimboloPreto("🎲", x + cellWidth / 2, y + 11, "11px Arial");
    }
  });

  desenharLegendaGantt(ctx, yInicioCPUs + numCpus * cellHeight + 30);
}

// Legenda completa em preto com padrões visuais do Projeto B (Req. 4)
function desenharLegendaGantt(ctx, yInicio) {
  ctx.fillStyle = "#000000";
  ctx.font = "bold 12px Arial";
  ctx.textAlign = "left";
  ctx.fillText("Legenda:", 12, yInicio);

  let xCoord = 72;

  // Periódica (bloco sólido neutro)
  ctx.fillStyle = "#d1d5db";
  ctx.fillRect(xCoord, yInicio - 10, 14, 12);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1;
  ctx.strokeRect(xCoord, yInicio - 10, 14, 12);
  ctx.fillStyle = "#000000";
  ctx.font = "11px Arial";
  ctx.fillText("Periódica", xCoord + 18, yInicio);

  // Servidor (hachurado diagonal limpo)
  xCoord += 75;
  preencherHachuradoDiagonal(ctx, xCoord, yInicio - 10, 14, 12, "#9ca3af");
  ctx.fillStyle = "#000000";
  ctx.fillText("Servidor", xCoord + 18, yInicio);

  // Aperiódica / Esporádica (borda dupla/espessa preta)
  xCoord += 70;
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(xCoord, yInicio - 10, 14, 12);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2.2;
  ctx.strokeRect(xCoord, yInicio - 10, 14, 12);
  ctx.fillStyle = "#000000";
  ctx.fillText("Aper/Esp", xCoord + 18, yInicio);

  // Suspensa
  xCoord += 72;
  ctx.fillStyle = "#000000";
  for (let px = xCoord; px < xCoord + 14; px += 4) {
    for (let py = yInicio - 9; py < yInicio + 2; py += 4) {
      ctx.fillRect(px, py, 2, 2);
    }
  }
  ctx.fillText("Suspensa", xCoord + 18, yInicio);

  // Ingresso
  xCoord += 72;
  ctx.font = "bold 13px Arial";
  ctx.fillText("↑", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Ingresso", xCoord + 11, yInicio);

  // Deadline
  xCoord += 60;
  ctx.font = "bold 13px Arial";
  ctx.fillText("↓", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Deadline", xCoord + 11, yInicio);

  // Término
  xCoord += 62;
  ctx.font = "bold 12px Arial";
  ctx.fillText("★", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Término", xCoord + 13, yInicio);

  // Deadline Miss
  xCoord += 62;
  ctx.font = "bold 12px Arial";
  ctx.fillText("✕", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Deadline Miss", xCoord + 13, yInicio);

  // Sorteio
  xCoord += 90;
  ctx.font = "12px Arial";
  ctx.fillText("🎲", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Sorteio", xCoord + 15, yInicio);
}

function exportarGanttParaPNG() {
  const canvas = document.getElementById('ganttCanvas');
  if (!canvas || canvas.width === 0 || canvas.height === 0) {
    alert("Não há gráfico renderizado para exportar.");
    return;
  }

  canvas.toBlob(blob => {
    if (!blob) {
      alert("Falha ao gerar o PNG do gráfico.");
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = `gantt_projeto_b_tick_${configSistema.tickAtual}.png`;
    link.href = url;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    log("Gráfico de Gantt exportado em PNG com sucesso!");
  }, "image/png");
}

// ============================================================================
// PARTE 7: MODIFICAÇÃO DINÂMICA, CRIAÇÃO DE TAREFAS (REQ. 3) E CONSOLE DE LOGS
// ============================================================================

function atualizarCamposGlobaisGUI() {
  document.getElementById('selectGlobalAlgo').value = configSistema.algoritmo;
  document.getElementById('inputGlobalQuantum').value = configSistema.quantum;
  if (document.getElementById('selectAperiodicPolicy')) {
    document.getElementById('selectAperiodicPolicy').value = configSistema.politicaAperiodica;
  }
}

function aplicarModificacaoGlobal() {
  const novoAlgo = document.getElementById('selectGlobalAlgo').value;
  const novoQuantum = parseInt(document.getElementById('inputGlobalQuantum').value, 10);
  const novaPoliticaAp = document.getElementById('selectAperiodicPolicy').value;

  if (isNaN(novoQuantum) || novoQuantum < 0) {
    alert("Erro de Validação: O quantum deve ser um número inteiro >= 0.");
    return;
  }

  // Reavalia escalonabilidade com o novo algoritmo
  const teste = executarTesteEscalonabilidade(configSistema.tarefas, novoAlgo, configSistema.qtdCpus);
  atualizarPainelEscalonabilidade(teste);
  if (!teste.escalonavel) {
    alert(`Alteração rejeitada pelo Teste de Escalonabilidade (Req. 3): ${teste.mensagem}`);
    return;
  }

  salvarSnapshot();

  configSistema.algoritmo = novoAlgo;
  configSistema.quantum = novoQuantum;
  configSistema.politicaAperiodica = novaPoliticaAp;

  log(`MODIFICAÇÃO GLOBAL: Algoritmo=${novoAlgo}, Quantum=${novoQuantum}, Política Fila Aperiódica=${novaPoliticaAp}.`);
  desenharGantt();
}

function atualizarDropdownTarefas() {
  const select = document.getElementById('selectTaskEdit');
  const valorAnterior = select.value;
  select.innerHTML = "";

  configSistema.tarefas.forEach(task => {
    const option = document.createElement('option');
    option.value = task.id;
    const extra = task.tipoTarefa === "SERVIDOR" && task.tipoServidor !== "BS"
      ? ` | Cap: ${task.capacidadeRestante}/${task.capacidadeMaxima}`
      : "";
    option.textContent = `${task.id} [${task.tipoTarefa}] (${task.estado}${extra})`;
    select.appendChild(option);
  });

  if (configSistema.tarefas.some(t => t.id === valorAnterior)) {
    select.value = valorAnterior;
  }

  if (configSistema.tarefas.length > 0) {
    carregarCamposEdicao();
  }
}

function carregarCamposEdicao() {
  const taskId = document.getElementById('selectTaskEdit').value;
  const task = configSistema.tarefas.find(t => t.id === taskId);
  if (!task) return;

  const estadosDisponiveis = ["PRONTA", "SUSPENSA", "ESPERANDO_PERIODO"];
  const estadoParaSelect = task.estado === "EXECUTANDO" ? "PRONTA" : task.estado;
  document.getElementById('selectStateEdit').value = estadosDisponiveis.includes(estadoParaSelect) ? estadoParaSelect : "PRONTA";
  document.getElementById('inputDurationEdit').value = task.tipoTarefa === "SERVIDOR"
    ? Math.max(1, task.capacidadeRestante)
    : Math.max(1, task.tempoRestanteCPU);
  document.getElementById('inputDeadlineEdit').value = task.prazo;
}

function aplicarModificacaoTarefa() {
  const taskId = document.getElementById('selectTaskEdit').value;
  const task = configSistema.tarefas.find(t => t.id === taskId);
  if (!task) return;

  if (task.estado === "CONCLUIDA") {
    alert(`Modificação inválida: A tarefa '${task.id}' já está concluída.`);
    return;
  }

  const novoEstado = document.getElementById('selectStateEdit').value;
  const novaDuracao = parseInt(document.getElementById('inputDurationEdit').value, 10);
  const novoPrazo = parseInt(document.getElementById('inputDeadlineEdit').value, 10);

  if (isNaN(novaDuracao) || novaDuracao <= 0 || isNaN(novoPrazo) || novoPrazo <= 0) {
    alert("Erro de Validação: Duração/Capacidade e Prazo devem ser maiores que zero.");
    return;
  }

  salvarSnapshot();

  const estadoAntigo = task.estado;
  task.estado = novoEstado;
  task.prazo = novoPrazo;

  if (task.tipoTarefa === "SERVIDOR") {
    task.capacidadeRestante = novaDuracao;
  } else {
    task.tempoRestanteCPU = novaDuracao;
  }

  if (task.estado === "PRONTA" || task.estado === "SUSPENSA") {
    task.deadlineAtual = task.inicioCicloAtual + novoPrazo;
    task.deadlinePerdidoRegistrado = configSistema.tickAtual > task.deadlineAtual;
    if (task.tipoServidor !== "BS") {
      eventosGantt.push({ tick: task.deadlineAtual, taskId: task.id, tipo: "DEADLINE" });
    }
  }

  const teste = executarTesteEscalonabilidade(configSistema.tarefas, configSistema.algoritmo, configSistema.qtdCpus);
  atualizarPainelEscalonabilidade(teste);

  log(`MODIFICAÇÃO MANUAL: '${task.id}' (${estadoAntigo} -> ${task.estado}, Restante=${novaDuracao}, Deadline=${task.deadlineAtual}).`);
  atualizarDropdownTarefas();
  desenharGantt();
}

// Requisito 3 (Projeto B): Criação dinâmica de tarefas durante a simulação com Teste de Escalonabilidade pré-admissão
function criarNovaTarefaDinamica() {
  try {
    const id = document.getElementById('newTaskId').value.trim();
    const cor = document.getElementById('newTaskColor').value.trim();
    const duracao = parseInt(document.getElementById('newTaskDuration').value, 10);
    const periodo = parseInt(document.getElementById('newTaskPeriod').value, 10);
    const prazo = parseInt(document.getElementById('newTaskDeadline').value, 10);
    const eventos = document.getElementById('newTaskEvents').value.trim();
    const ingressoAtual = configSistema.tickAtual;

    if (!id) throw new Error("Informe um ID válido para a nova tarefa.");
    if (configSistema.tarefas.some(t => t.id.toLowerCase() === id.toLowerCase())) {
      throw new Error(`Já existe uma tarefa com o ID '${id}'.`);
    }
    if (!/^#?[0-9A-Fa-f]{6}$/.test(cor)) {
      throw new Error("Cor RGB hexadecimal inválida (use 6 dígitos hex, ex.: 8E44AD).");
    }
    if (isNaN(duracao) || duracao <= 0 || isNaN(periodo) || isNaN(prazo) || prazo <= 0) {
      throw new Error("Duração e Prazo devem ser > 0, e Período deve ser um inteiro válido.");
    }
    if (detectarTipoServidor(id) && periodo <= 0) {
      throw new Error("Servidores (BSxx, PSxx, DSxx, SSxx) devem ter período > 0.");
    }

    const novaTarefa = new TCB(id, cor, ingressoAtual, duracao, periodo, prazo, eventos);
    const conjuntoCandidato = [...configSistema.tarefas, novaTarefa];

    // Executa o teste de escalonabilidade ANTES de incluir a tarefa no sistema (Req. 3)
    const resultadoTeste = executarTesteEscalonabilidade(conjuntoCandidato, configSistema.algoritmo, configSistema.qtdCpus);
    atualizarPainelEscalonabilidade(resultadoTeste);

    if (!resultadoTeste.escalonavel) {
      log(`ADMISSÃO REJEITADA (Req. 3): Nova tarefa '${id}' recusada -> ${resultadoTeste.mensagem}`);
      alert(`Tarefa '${id}' recusada pelo Teste de Escalonabilidade:\n\n${resultadoTeste.mensagem}`);
      return;
    }

    salvarSnapshot();
    configSistema.tarefas.push(novaTarefa);
    configSistema.tarefas.sort((a, b) => compararIds(b.id, a.id));

    // Registra eventos iniciais no tick de criação
    if (novaTarefa.tipoTarefa !== "ESPORADICA") {
      eventosGantt.push({ tick: ingressoAtual, taskId: novaTarefa.id, tipo: "INGRESSO" });
      if (novaTarefa.tipoServidor !== "BS") {
        eventosGantt.push({ tick: novaTarefa.deadlineAtual, taskId: novaTarefa.id, tipo: "DEADLINE" });
      }
    }

    log(`NOVA TAREFA ADMITIDA (tick ${ingressoAtual}): '${novaTarefa.id}' [${novaTarefa.tipoTarefa}] aprovada no Teste de Escalonabilidade!`);
    document.getElementById('newTaskId').value = "";
    atualizarDropdownTarefas();
    desenharGantt();
  } catch (err) {
    alert(`Erro ao criar tarefa: ${err.message}`);
    log(`ERRO NA CRIAÇÃO DE TAREFA: ${err.message}`);
  }
}

const MAX_LOG_LINES = 500;
let modoBatchLog = false;
let bufferBatchLog = [];

function descarregarBufferLog() {
  modoBatchLog = false;
  if (bufferBatchLog.length === 0) return;

  const logBox = document.getElementById('logOutput');
  const fragment = document.createDocumentFragment();

  bufferBatchLog.forEach(msg => {
    const linha = document.createElement('div');
    linha.textContent = `> ${msg}`;
    fragment.appendChild(linha);
  });

  logBox.appendChild(fragment);
  while (logBox.childElementCount > MAX_LOG_LINES) {
    logBox.removeChild(logBox.firstElementChild);
  }
  logBox.scrollTop = logBox.scrollHeight;
  bufferBatchLog = [];
}

function log(mensagem) {
  if (modoBatchLog) {
    if (bufferBatchLog.length >= MAX_LOG_LINES) {
      bufferBatchLog.shift();
    }
    bufferBatchLog.push(mensagem);
    return;
  }

  const logBox = document.getElementById('logOutput');
  const linha = document.createElement('div');
  linha.textContent = `> ${mensagem}`;
  logBox.appendChild(linha);

  while (logBox.childElementCount > MAX_LOG_LINES) {
    logBox.removeChild(logBox.firstElementChild);
  }
  logBox.scrollTop = logBox.scrollHeight;
}