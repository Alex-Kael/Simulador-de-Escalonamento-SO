// ============================================================================
// PARTE 1: ESTRUTURA DE DADOS (TCB), UTILITÁRIOS DE ID E ESCALONADORES
// ============================================================================

// Classe Task Control Block (TCB) - Requisito 1.3: armazena todas as informações
// da tarefa em uma única estrutura de dados antes, durante e depois da simulação.
class TCB {
  constructor(id, cor, ingresso, duracao, periodo, prazo, listaEventos) {
    // Mantém o ID como string limpa para suportar tanto números ("1") quanto textos ("T1", "BS01")
    this.id = String(id).trim();
    this.cor = cor.startsWith('#') ? cor : `#${cor}`;
    this.ingresso = parseInt(ingresso, 10);
    this.duracao = parseInt(duracao, 10);
    this.periodo = parseInt(periodo, 10);
    this.prazo = parseInt(prazo, 10);
    this.listaEventos = listaEventos || "";

    // Controle de ciclo e estado atual da tarefa
    this.estado = (this.ingresso === 0) ? "PRONTA" : "AGUARDANDO_INGRESSO";
    this.tempoRestanteCPU = this.duracao;
    this.inicioCicloAtual = this.ingresso;
    this.proximoIngresso = this.ingresso;
    this.deadlineAtual = this.ingresso + this.prazo;
    this.deadlinePerdidoRegistrado = false; // Evita registrar múltiplos deadline misses no mesmo ciclo
    this.execucoesConcluidas = 0;

    // Controle de execução e preempção nas CPUs
    this.cpuAtual = -1;
    this.ticksExecutadosContinuos = 0;
    this.sofreuPreempcaoQuantum = false; // Impede que o desempate devolva a CPU imediatamente após estourar quantum
  }
}

// Ordenação natural para IDs em string (ex.: "2" < "10" e "T2" < "T10"), ignorando maiúsculas/minúsculas (Req. 2.5 e 3.3.2)
function compararIds(idA, idB) {
  return String(idA).localeCompare(String(idB), undefined, {
    numeric: true,
    sensitivity: 'base'
  });
}

// Definição desacoplada dos algoritmos de escalonamento (Requisito 4 e 4.2)
const Escalonadores = {
  RM: { // Rate Monotonic: menor período tem maior prioridade
    nome: "Rate Monotonic",
    comparar: (a, b) => a.periodo - b.periodo
  },
  EDF: { // Earliest Deadline First: deadline absoluto mais próximo tem maior prioridade
    nome: "Earliest Deadline First",
    comparar: (a, b) => a.deadlineAtual - b.deadlineAtual
  }
};

// Configuração global e históricos da simulação
let configSistema = {
  algoritmo: "RM",
  quantum: 2,
  qtdCpus: 2,
  tarefas: [],
  tickAtual: 0
};

let ultimoConteudoTexto = null;
let historicoEstados = [];
let historicoExecucaoGantt = [];
let eventosGantt = [];

// ============================================================================
// PARTE 2: INICIALIZAÇÃO E PARSER DO ARQUIVO DE CONFIGURAÇÃO
// ============================================================================

window.addEventListener('DOMContentLoaded', () => {
  carregarCenarioPadrao();
  conectarEventos();
});

// Carrega valores padrão configuráveis (Requisito 3.2)
function carregarCenarioPadrao() {
  ultimoConteudoTexto = null;
  configSistema.algoritmo = "RM";
  configSistema.quantum = 2;
  configSistema.qtdCpus = 2;
  configSistema.tickAtual = 0;
  historicoEstados = [];
  historicoExecucaoGantt = [];
  eventosGantt = [];

  configSistema.tarefas = [
    new TCB("T2", "00FF00", "2", "2", "6", "6", ""),
    new TCB("T1", "FF0000", "0", "3", "10", "10", "")
  ];

  // Ordena para exibição na UI (maior ID no topo, menor ID próximo ao eixo X)
  configSistema.tarefas.sort((a, b) => compararIds(b.id, a.id));

  configSistema.tarefas.forEach(t => {
    if (t.ingresso === 0) {
      eventosGantt.push({ tick: 0, taskId: t.id, tipo: "INGRESSO" });
      eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
    }
  });

  document.getElementById('logOutput').innerHTML = "";
  log(`Sistema inicializado com Parâmetros Padrão: Algoritmo=${configSistema.algoritmo}, Quantum=${configSistema.quantum}, CPUs=${configSistema.qtdCpus}`);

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
  document.getElementById('selectTaskEdit').addEventListener('change', carregarCamposEdicao);
}

function carregarArquivoConfig(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(evt) {
    try {
      ultimoConteudoTexto = evt.target.result;
      parseConfigFile(ultimoConteudoTexto);
      log(`Arquivo carregado com sucesso! Algoritmo: ${configSistema.algoritmo}, Quantum: ${configSistema.quantum}, CPUs: ${configSistema.qtdCpus}`);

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

// Interpreta e valida o arquivo texto conforme Requisitos 3.3.1 a 3.3.7 e 4.4
function parseConfigFile(conteudoTexto) {
  const linhas = conteudoTexto.split(/\r?\n/);
  const linhasValidas = [];

  // Ignora linhas em branco e remove ';' opcional no final (Req. 3.3.3 e 3.3.6)
  for (let linha of linhas) {
    linha = linha.trim();
    if (linha.endsWith(';')) linha = linha.slice(0, -1).trim();
    if (linha.length > 0) linhasValidas.push(linha);
  }

  if (linhasValidas.length < 2) {
    throw new Error("O arquivo deve conter pelo menos 2 linhas: parâmetros do sistema e uma tarefa.");
  }

  // Validação da Linha 1: algoritmo_escalonamento; quantum; qtde_cpus
  const pGlobal = linhasValidas[0].split(';');
  if (pGlobal.length < 3) {
    throw new Error("Linha 1 inválida. Formato esperado: algoritmo; quantum; qtde_cpus");
  }

  const algo = pGlobal[0].trim().toUpperCase(); // Case-insensitive (Req. 3.3.2)
  const quantum = parseInt(pGlobal[1].trim(), 10);
  const qtdCpus = parseInt(pGlobal[2].trim(), 10);

  if (!Escalonadores[algo]) {
    throw new Error(`Algoritmo '${pGlobal[0].trim()}' não suportado no Projeto A. Use RM ou EDF.`);
  }
  if (isNaN(quantum) || quantum < 0) {
    throw new Error(`Quantum inválido ('${pGlobal[1].trim()}'). Deve ser um inteiro >= 0.`);
  }
  if (isNaN(qtdCpus) || qtdCpus < 1) {
    throw new Error(`Quantidade de CPUs inválida ('${pGlobal[2].trim()}'). Deve ser >= 1.`);
  }

  // Limpa o console ANTES de emitir avisos de leitura para não apagá-los
  document.getElementById('logOutput').innerHTML = "";

  configSistema.algoritmo = algo;
  configSistema.quantum = quantum;
  configSistema.qtdCpus = qtdCpus;
  configSistema.tarefas = [];
  configSistema.tickAtual = 0;
  historicoEstados = [];
  historicoExecucaoGantt = [];
  eventosGantt = [];

  const idsRegistrados = new Set();

  // Interpretação das tarefas (a partir da linha 2)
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

    // Req. 3.3 e 3.3.2: ID único e case-insensitive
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
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Período inválido.`);
    }
    // Req. 3.3: período < 0 é erro no arquivo
    if (periodo < 0) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Período negativo (${periodo}) é inválido.`);
    }
    if (isNaN(prazo) || prazo <= 0) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Prazo (deadline) deve ser maior que zero.`);
    }

    // Req. 4.4: período === 0 indica tarefa aperiódica -> ignorar e reportar claramente
    if (periodo === 0) {
      log(`AVISO (Req. 4.4): Tarefa '${id}' é aperiódica (período = 0) e foi ignorada no Projeto A.`);
      continue;
    }

    const task = new TCB(id, cor, ingresso, duracao, periodo, prazo, eventos);
    configSistema.tarefas.push(task);

    if (task.ingresso === 0) {
      eventosGantt.push({ tick: 0, taskId: task.id, tipo: "INGRESSO" });
      eventosGantt.push({ tick: task.deadlineAtual, taskId: task.id, tipo: "DEADLINE" });
    }
  }

  if (configSistema.tarefas.length === 0) {
    throw new Error("Nenhuma tarefa periódica válida encontrada no arquivo para simular.");
  }

  configSistema.tarefas.sort((a, b) => compararIds(b.id, a.id));
}

// ============================================================================
// PARTE 3: COMPARAÇÃO DETERMINÍSTICA E DESEMPATE POR SORTEIO (REQUISITO 4.3)
// ============================================================================

// Compara duas tarefas usando APENAS os critérios determinísticos (sem efeito colateral de sorteio)
function compararDeterministico(a, b, tarefasExecutandoAnterior, cpuAtual) {
  // 0. Critério principal do algoritmo selecionado (RM: menor período; EDF: menor deadlineAtual)
  const compBase = Escalonadores[configSistema.algoritmo].comparar(a, b);
  if (compBase !== 0) return compBase;

  // 1. Critério 1 (Req. 4.3): tarefa que estava executando imediatamente antes (evita troca de contexto)
  // Observação: se a tarefa acabou de estourar o quantum, ela perde essa preferência para permitir alternância.
  const aEstavaNaCpuAtual = !a.sofreuPreempcaoQuantum && tarefasExecutandoAnterior[cpuAtual]?.id === a.id;
  const bEstavaNaCpuAtual = !b.sofreuPreempcaoQuantum && tarefasExecutandoAnterior[cpuAtual]?.id === b.id;
  if (aEstavaNaCpuAtual !== bEstavaNaCpuAtual) return aEstavaNaCpuAtual ? -1 : 1;

  const aEstavaEmAlgumaCpu = !a.sofreuPreempcaoQuantum && tarefasExecutandoAnterior.some(t => t?.id === a.id);
  const bEstavaEmAlgumaCpu = !b.sofreuPreempcaoQuantum && tarefasExecutandoAnterior.some(t => t?.id === b.id);
  if (aEstavaEmAlgumaCpu !== bEstavaEmAlgumaCpu) return aEstavaEmAlgumaCpu ? -1 : 1;

  // 2. Critério 2 (Req. 4.3): prazo da tarefa (menor prazo relativo tem prioridade)
  if (a.prazo !== b.prazo) return a.prazo - b.prazo;

  // 3. Critério 3 (Req. 4.3): instante de ingresso da tarefa (quem chegou antes é escolhida)
  if (a.ingresso !== b.ingresso) return a.ingresso - b.ingresso;

  // 4. Critério 4 (Req. 4.3): duração da tarefa (menor duração deve ser escolhida)
  if (a.duracao !== b.duracao) return a.duracao - b.duracao;

  // Empate total nos critérios determinísticos
  return 0;
}

// Seleciona a próxima tarefa pronta para a CPU atual, aplicando o sorteio (Critério 5) SOMENTE se houver empate no topo
function selecionarProximaTarefa(tarefasProntas, tarefasExecutandoAnterior, cpuAtual, tickAtual) {
  if (tarefasProntas.length === 0) return null;

  // Ordena deterministicamente
  tarefasProntas.sort((a, b) => compararDeterministico(a, b, tarefasExecutandoAnterior, cpuAtual));

  // Coleta todas as tarefas que empataram no topo com a primeira colocada em TODOS os critérios determinísticos
  const primeira = tarefasProntas[0];
  const empatadasNoTopo = tarefasProntas.filter(
    t => compararDeterministico(primeira, t, tarefasExecutandoAnterior, cpuAtual) === 0
  );

  let escolhida = primeira;

  // Critério 5 (Req. 4.3): sorteio apenas quando há empate real para assumir a CPU neste tick
  if (empatadasNoTopo.length > 1) {
    const indiceSorteado = Math.floor(Math.random() * empatadasNoTopo.length);
    escolhida = empatadasNoTopo[indiceSorteado];
    eventosGantt.push({ tick: tickAtual, taskId: escolhida.id, tipo: "SORTEIO" });
    log(`SORTEIO (Req. 4.3): Empate entre [${empatadasNoTopo.map(t => t.id).join(", ")}] -> Tarefa '${escolhida.id}' escolhida para CPU ${cpuAtual + 1}.`);
  }

  // Remove a tarefa escolhida da fila global de prontas (Req. 1.2)
  const idxRemover = tarefasProntas.findIndex(t => t.id === escolhida.id);
  tarefasProntas.splice(idxRemover, 1);

  return escolhida;
}

// ============================================================================
// PARTE 4: MOTOR DE SIMULAÇÃO POR TICKS E CONTROLE DE HISTÓRICO (UNDO)
// ============================================================================

// Salva o estado completo do sistema e das TCBs para permitir retroceder ticks (Requisito 1.5.2)
function salvarSnapshot() {
  const snapshot = {
    tickAtual: configSistema.tickAtual,
    algoritmo: configSistema.algoritmo,
    quantum: configSistema.quantum,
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
      sofreuPreempcaoQuantum: t.sofreuPreempcaoQuantum
    })),
    gantt: JSON.parse(JSON.stringify(historicoExecucaoGantt)),
    eventos: JSON.parse(JSON.stringify(eventosGantt))
  };
  historicoEstados.push(snapshot);
  document.getElementById('btnBack').disabled = false;
}

// Avança 1 tick no relógio global do sistema (Requisito 1.1)
function avancarTick(renderizar = true) {
  const deveRenderizar = (renderizar !== false);

  if (todasTarefasConcluidas()) {
    log(`Simulação Concluída! Todas as tarefas completaram 10 execuções (Requisito 4.4).`);
    if (deveRenderizar) desenharGantt();
    return;
  }

  salvarSnapshot();
  const tick = configSistema.tickAtual;
  log(`--- TICK ${tick} ---`);

  // 1. Identifica quais tarefas estavam executando no tick anterior em cada CPU
  const tarefasExecutandoAnterior = [];
  for (let c = 0; c < configSistema.qtdCpus; c++) {
    const registroAnterior = historicoExecucaoGantt.find(
      h => h.tick === tick - 1 && h.cpu === c && h.taskId !== null
    );
    if (registroAnterior) {
      const taskAnterior = configSistema.tarefas.find(t => t.id === registroAnterior.taskId);
      tarefasExecutandoAnterior[c] = (taskAnterior && (taskAnterior.estado === "PRONTA" || taskAnterior.estado === "EXECUTANDO"))
        ? taskAnterior
        : null;
    } else {
      tarefasExecutandoAnterior[c] = null;
    }
  }

  // 2. Atualiza ativações (ingresso/período) e verifica vencimento de prazos (deadlines)
  configSistema.tarefas.forEach(t => {
    if (t.execucoesConcluidas >= 10) {
      t.estado = "CONCLUIDA";
      return;
    }

    // Primeiro ingresso da tarefa no sistema
    if (t.estado === "AGUARDANDO_INGRESSO" && tick >= t.ingresso) {
      t.estado = "PRONTA";
      t.tempoRestanteCPU = t.duracao;
      t.inicioCicloAtual = tick;
      t.deadlineAtual = tick + t.prazo;
      t.deadlinePerdidoRegistrado = false;
      t.sofreuPreempcaoQuantum = false;
      eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
      eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
      log(`Tarefa '${t.id}' INGRESSOU no sistema (Deadline: ${t.deadlineAtual}).`);
    }

    // Reativação periódica para o próximo ciclo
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
      log(`Tarefa '${t.id}' REATIVADA para novo período (Deadline: ${t.deadlineAtual}).`);
    }

    // Verificação exata de Deadline Miss (Req. 3.3): ocorre no instante tick === deadlineAtual se ainda não terminou
    if ((t.estado === "PRONTA" || t.estado === "EXECUTANDO") && tick >= t.deadlineAtual && !t.deadlinePerdidoRegistrado) {
      t.deadlinePerdidoRegistrado = true;
      log(`ALERTA (Req. 3.3): Tarefa '${t.id}' perdeu o prazo (Deadline Missed no tick ${tick})!`);
      eventosGantt.push({ tick: tick, taskId: t.id, tipo: "DEADLINE_MISS" });
    }

    // Registra tarefas suspensas manualmente pelo usuário (Req. 2.1)
    if (t.estado === "SUSPENSA") {
      historicoExecucaoGantt.push({ tick: tick, cpu: null, taskId: t.id, estado: "SUSPENSA" });
    }
  });

  // 3. Verifica preempção por expiração de Quantum (Tempo Compartilhado - Req. 1)
  if (configSistema.quantum > 0) {
    configSistema.tarefas.forEach(t => {
      if (t.estado === "EXECUTANDO" && t.ticksExecutadosContinuos >= configSistema.quantum && t.tempoRestanteCPU > 0) {
        log(`QUANTUM EXPIRADO: Tarefa '${t.id}' sofreu preempção após ${configSistema.quantum} ticks.`);
        t.estado = "PRONTA";
        t.ticksExecutadosContinuos = 0;
        t.sofreuPreempcaoQuantum = true;
      }
    });
  }

  // 4. Fila global de tarefas prontas para distribuição entre as CPUs (Req. 1.2)
  let tarefasProntas = configSistema.tarefas.filter(t => t.estado === "PRONTA" || t.estado === "EXECUTANDO");
  configSistema.tarefas.forEach(t => { t.cpuAtual = -1; });

  // 5. Aloca tarefas nas CPUs disponíveis minimizando ociosidade (Req. 1.2)
  for (let cpu = 0; cpu < configSistema.qtdCpus; cpu++) {
    if (tarefasProntas.length === 0) {
      log(`CPU ${cpu + 1}: Desligada / Ociosa no tick ${tick}.`);
      historicoExecucaoGantt.push({ tick: tick, cpu: cpu, taskId: null, estado: "OCIOSA" });
      continue;
    }

    const tarefaEscolhida = selecionarProximaTarefa(tarefasProntas, tarefasExecutandoAnterior, cpu, tick);
    tarefaEscolhida.estado = "EXECUTANDO";
    tarefaEscolhida.cpuAtual = cpu;
    tarefaEscolhida.ticksExecutadosContinuos++;
    tarefaEscolhida.sofreuPreempcaoQuantum = false;

    log(`CPU ${cpu + 1}: Executando Tarefa '${tarefaEscolhida.id}' (Restante: ${tarefaEscolhida.tempoRestanteCPU} ticks, Deadline: ${tarefaEscolhida.deadlineAtual}).`);

    historicoExecucaoGantt.push({
      tick: tick,
      cpu: cpu,
      taskId: tarefaEscolhida.id,
      cor: tarefaEscolhida.cor,
      estado: "EXECUTANDO",
      aposDeadline: tarefaEscolhida.deadlinePerdidoRegistrado
    });

    tarefaEscolhida.tempoRestanteCPU--;

    // Verifica conclusão da ocorrência atual da tarefa
    if (tarefaEscolhida.tempoRestanteCPU <= 0) {
      tarefaEscolhida.execucoesConcluidas++;
      tarefaEscolhida.ticksExecutadosContinuos = 0;
      eventosGantt.push({ tick: tick + 1, taskId: tarefaEscolhida.id, tipo: "CONCLUSAO" });
      log(`Tarefa '${tarefaEscolhida.id}' CONCLUIU a execução ${tarefaEscolhida.execucoesConcluidas}/10.`);

      if (tarefaEscolhida.execucoesConcluidas >= 10) {
        tarefaEscolhida.estado = "CONCLUIDA";
      } else {
        tarefaEscolhida.estado = "ESPERANDO_PERIODO";
        tarefaEscolhida.proximoIngresso += tarefaEscolhida.periodo;
      }
    }
  }

  configSistema.tickAtual++;

  if (deveRenderizar) {
    atualizarDropdownTarefas();
    atualizarMetricasCPUs();
    desenharGantt();
  }
}

// Retrocede 1 tick restaurando o snapshot anterior (Requisito 1.5.2)
function retrocederTick() {
  if (historicoEstados.length === 0) return;

  const ultimoEstado = historicoEstados.pop();
  configSistema.tickAtual = ultimoEstado.tickAtual;
  configSistema.algoritmo = ultimoEstado.algoritmo;
  configSistema.quantum = ultimoEstado.quantum;
  historicoExecucaoGantt = ultimoEstado.gantt;
  eventosGantt = ultimoEstado.eventos;

  ultimoEstado.tarefas.forEach(tSalva => {
    const tAtual = configSistema.tarefas.find(t => t.id === tSalva.id);
    if (tAtual) {
      tAtual.estado = tSalva.estado;
      tAtual.prazo = tSalva.prazo;
      tAtual.tempoRestanteCPU = tSalva.tempoRestanteCPU;
      tAtual.inicioCicloAtual = tSalva.inicioCicloAtual;
      tAtual.proximoIngresso = tSalva.proximoIngresso;
      tAtual.deadlineAtual = tSalva.deadlineAtual;
      tAtual.deadlinePerdidoRegistrado = tSalva.deadlinePerdidoRegistrado;
      tAtual.execucoesConcluidas = tSalva.execucoesConcluidas;
      tAtual.cpuAtual = tSalva.cpuAtual;
      tAtual.ticksExecutadosContinuos = tSalva.ticksExecutadosContinuos;
      tAtual.sofreuPreempcaoQuantum = tSalva.sofreuPreempcaoQuantum;
    }
  });

  log(`<<< Retrocedido para o TICK ${configSistema.tickAtual}`);
  if (historicoEstados.length === 0) document.getElementById('btnBack').disabled = true;

  atualizarCamposGlobaisGUI();
  atualizarDropdownTarefas();
  atualizarMetricasCPUs();
  desenharGantt();
}

// Execução completa sem intervenção humana (Requisitos 1.5.3 e 2.4)
function executarTudo() {
  const maiorPeriodo = configSistema.tarefas.reduce((max, t) => Math.max(max, t.periodo), 10);
  const limiteSeguranca = Math.max(10000, maiorPeriodo * 25);
  let passos = 0;

  while (!todasTarefasConcluidas() && passos < limiteSeguranca) {
    avancarTick(false);
    passos++;
  }

  if (todasTarefasConcluidas()) {
    log(`Execução completa finalizada no tick ${configSistema.tickAtual}!`);
  } else {
    log(`AVISO: Simulação interrompida no limite de segurança (${limiteSeguranca} ticks) devido a possível sobrecarga.`);
  }

  atualizarDropdownTarefas();
  atualizarMetricasCPUs();
  desenharGantt();
}

function todasTarefasConcluidas() {
  return configSistema.tarefas.length > 0 &&
         configSistema.tarefas.every(t => t.execucoesConcluidas >= 10);
}

// ============================================================================
// PARTE 5: MÉTRICAS DE CPU E DESENHO DO GRÁFICO DE GANTT (REQUISITOS 2.1 A 2.5)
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

function desenharGantt() {
  const canvas = document.getElementById('ganttCanvas');
  const ctx = canvas.getContext('2d');
  const tarefas = configSistema.tarefas;

  if (tarefas.length === 0) return;

  // Garante que o eixo X comporte tanto o tick atual quanto os próximos deadlines visíveis
  const maxEventoVisivel = eventosGantt.reduce((max, ev) => {
    if (ev.tipo === "DEADLINE" && ev.tick <= configSistema.tickAtual + 15) {
      return Math.max(max, ev.tick);
    }
    return ev.tick <= configSistema.tickAtual + 1 ? Math.max(max, ev.tick) : max;
  }, 0);

  const totalTicks = Math.max(configSistema.tickAtual + 2, maxEventoVisivel + 1, 20);
  const cellWidth = 38;
  const cellHeight = 38;
  const marginLeft = 95;
  const marginTop = 45;
  const numCpus = configSistema.qtdCpus;

  const alturaTarefas = tarefas.length * cellHeight;
  const alturaCPUs = numCpus * cellHeight;
  const marginBottom = 95;

  canvas.width = marginLeft + totalTicks * cellWidth + 30;
  canvas.height = marginTop + alturaTarefas + 35 + alturaCPUs + marginBottom;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 1. Eixo X (Instantes de Tempo / Ticks nas linhas verticais)
  ctx.fillStyle = "#333333";
  ctx.font = "12px Arial";
  ctx.textAlign = "center";
  for (let t = 0; t <= totalTicks; t++) {
    const x = marginLeft + t * cellWidth;
    ctx.fillText(t.toString(), x, marginTop - 12);

    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, marginTop);
    ctx.lineTo(x, marginTop + alturaTarefas + 35 + alturaCPUs);
    ctx.stroke();
  }

  // 2. Eixo Y - Seção de Tarefas (Req. 2.5: menor ID mais próximo do eixo X)
  const tarefasOrdenadasGantt = [...tarefas].sort((a, b) => compararIds(a.id, b.id));

  tarefasOrdenadasGantt.forEach((task, index) => {
    const linhaVisual = (tarefasOrdenadasGantt.length - 1) - index;
    const y = marginTop + linhaVisual * cellHeight;

    ctx.fillStyle = "#000000";
    ctx.font = "bold 12px Arial";
    ctx.textAlign = "right";
    ctx.fillText(task.id, marginLeft - 12, y + cellHeight / 2 + 4);

    ctx.strokeStyle = "#cccccc";
    ctx.lineWidth = 1;
    ctx.strokeRect(marginLeft, y, totalTicks * cellWidth, cellHeight);
  });

  // 3. Eixo Y - Seção de Processadores (Req. 1.2)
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
    ctx.fillText(`CPU ${c + 1}`, marginLeft - 12, yCpu + cellHeight / 2 + 4);

    ctx.strokeStyle = "#aaaaaa";
    ctx.strokeRect(marginLeft, yCpu, totalTicks * cellWidth, cellHeight);
  }

  // 4. Desenho dos blocos de execução e suspensão (Req. 2.1 - blocos limpos, sem linhas pontilhadas)
  historicoExecucaoGantt.forEach(item => {
    const x = marginLeft + item.tick * cellWidth;

    if (item.taskId !== null && item.taskId !== undefined) {
      const taskIndex = tarefasOrdenadasGantt.findIndex(t => t.id === item.taskId);
      if (taskIndex !== -1) {
        const linhaVisual = (tarefasOrdenadasGantt.length - 1) - taskIndex;
        const yTask = marginTop + linhaVisual * cellHeight;

        if (item.estado === "EXECUTANDO") {
          ctx.fillStyle = item.cor || "#333333";
          ctx.fillRect(x + 1, yTask + 6, cellWidth - 2, cellHeight - 12);

          ctx.fillStyle = "#ffffff";
          ctx.font = "bold 10px Arial";
          ctx.textAlign = "center";
          ctx.fillText(`C${item.cpu + 1}`, x + cellWidth / 2, yTask + cellHeight / 2 + 3);
        } else if (item.estado === "SUSPENSA") {
          // Req. 2.1: tarefa suspensa indicada com cor preta e preenchimento pontilhado
          ctx.fillStyle = "#000000";
          for (let px = x + 4; px < x + cellWidth - 4; px += 5) {
            for (let py = yTask + 7; py < yTask + cellHeight - 7; py += 5) {
              ctx.fillRect(px, py, 2, 2);
            }
          }
        }
      }
    }

    // Blocos na Seção das CPUs (Ativa vs Desligada/OFF)
    if (item.cpu !== null && item.cpu !== undefined) {
      const yCpu = yInicioCPUs + item.cpu * cellHeight;

      if (item.estado === "OCIOSA") {
        ctx.fillStyle = "#6c757d";
        ctx.fillRect(x + 1, yCpu + 4, cellWidth - 2, cellHeight - 8);

        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 9px Arial";
        ctx.textAlign = "center";
        ctx.fillText("OFF", x + cellWidth / 2, yCpu + cellHeight / 2 + 3);
      } else if (item.estado === "EXECUTANDO") {
        ctx.fillStyle = "#28a745";
        ctx.fillRect(x + 1, yCpu + 4, cellWidth - 2, cellHeight - 8);

        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 9px Arial";
        ctx.textAlign = "center";
        ctx.fillText(item.taskId, x + cellWidth / 2, yCpu + cellHeight / 2 + 3);
      }
    }
  });

  // Helper para desenhar ícones em preto sólido com contorno branco sutil (legível sobre qualquer cor de tarefa)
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

  // 5. Desenho dos eventos nos instantes exatos, todos em preto e em posições sem sobreposição
  eventosGantt.forEach(ev => {
    if (ev.tick > totalTicks) return;
    if (ev.tipo !== "DEADLINE" && ev.tick > configSistema.tickAtual + 1) return;

    const taskIndex = tarefasOrdenadasGantt.findIndex(t => t.id === ev.taskId);
    if (taskIndex === -1) return;

    const linhaVisual = (tarefasOrdenadasGantt.length - 1) - taskIndex;
    const x = marginLeft + ev.tick * cellWidth;
    const y = marginTop + linhaVisual * cellHeight;

    if (ev.tipo === "DEADLINE") {
      // Seta preta para baixo no topo da linha do tick (sem linha vertical pontilhada)
      desenharSimboloPreto("↓", x, y + 11, "bold 13px Arial");
    } else if (ev.tipo === "INGRESSO") {
      // Seta preta para cima na base da linha do tick (não colide com ↓ mesmo se prazo === período)
      desenharSimboloPreto("↑", x, y + cellHeight - 2, "bold 13px Arial");
    } else if (ev.tipo === "CONCLUSAO") {
      // Estrela preta no canto superior direito do bloco concluído
      desenharSimboloPreto("★", x - 7, y + 11, "bold 11px Arial");
    } else if (ev.tipo === "DEADLINE_MISS") {
      // X preto no centro da linha do deadline perdido
      desenharSimboloPreto("✕", x, y + cellHeight / 2 + 4, "bold 13px Arial");
    } else if (ev.tipo === "SORTEIO") {
      // Ícone de sorteio no topo central do bloco escolhido
      desenharSimboloPreto("🎲", x + cellWidth / 2, y + 11, "11px Arial");
    }
  });

  desenharLegendaGantt(ctx, yInicioCPUs + numCpus * cellHeight + 30);
}

// Legenda completa em preto para não se misturar com as cores das tarefas (Requisito Geral 3)
function desenharLegendaGantt(ctx, yInicio) {
  ctx.fillStyle = "#000000";
  ctx.font = "bold 12px Arial";
  ctx.textAlign = "left";
  ctx.fillText("Legenda:", 15, yInicio);

  let xCoord = 78;

  // Executando (bloco neutro com borda preta para representar a cor configurada da tarefa)
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(xCoord, yInicio - 10, 14, 12);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1;
  ctx.strokeRect(xCoord, yInicio - 10, 14, 12);
  ctx.fillStyle = "#000000";
  ctx.font = "11px Arial";
  ctx.fillText("Executando (Cor+CPU)", xCoord + 18, yInicio);

  // Suspensa
  xCoord += 145;
  ctx.fillStyle = "#000000";
  for (let px = xCoord; px < xCoord + 14; px += 4) {
    for (let py = yInicio - 9; py < yInicio + 2; py += 4) {
      ctx.fillRect(px, py, 2, 2);
    }
  }
  ctx.fillText("Suspensa", xCoord + 18, yInicio);

  // Ingresso
  xCoord += 75;
  ctx.fillStyle = "#000000";
  ctx.font = "bold 13px Arial";
  ctx.fillText("↑", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Ingresso", xCoord + 12, yInicio);

  // Deadline Esperado
  xCoord += 65;
  ctx.font = "bold 13px Arial";
  ctx.fillText("↓", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Deadline", xCoord + 12, yInicio);

  // Término Ciclo
  xCoord += 68;
  ctx.font = "bold 12px Arial";
  ctx.fillText("★", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Término", xCoord + 14, yInicio);

  // Deadline Missed
  xCoord += 65;
  ctx.font = "bold 12px Arial";
  ctx.fillText("✕", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Deadline Miss", xCoord + 14, yInicio);

  // Sorteio
  xCoord += 95;
  ctx.font = "12px Arial";
  ctx.fillText("🎲", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Sorteio", xCoord + 16, yInicio);
}

// Exporta o gráfico de Gantt completo em PNG (Requisito 2.4)
function exportarGanttParaPNG() {
  const canvas = document.getElementById('ganttCanvas');
  const imageURI = canvas.toDataURL("image/png");

  const link = document.createElement('a');
  link.download = `gantt_escalonamento_tick_${configSistema.tickAtual}.png`;
  link.href = imageURI;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  log("Gráfico de Gantt exportado em PNG com sucesso!");
}

// ============================================================================
// PARTE 6: MODIFICAÇÃO DINÂMICA EM TEMPO DE SIMULAÇÃO E CONSOLE DE LOGS
// ============================================================================

function atualizarCamposGlobaisGUI() {
  document.getElementById('selectGlobalAlgo').value = configSistema.algoritmo;
  document.getElementById('inputGlobalQuantum').value = configSistema.quantum;
}

function aplicarModificacaoGlobal() {
  const novoAlgo = document.getElementById('selectGlobalAlgo').value;
  const novoQuantum = parseInt(document.getElementById('inputGlobalQuantum').value, 10);

  if (isNaN(novoQuantum) || novoQuantum < 0) {
    alert("Erro de Validação (Req. 3.1): O quantum deve ser um número inteiro >= 0.");
    return;
  }

  salvarSnapshot();

  const algoAntigo = configSistema.algoritmo;
  const quantumAntigo = configSistema.quantum;

  configSistema.algoritmo = novoAlgo;
  configSistema.quantum = novoQuantum;

  log(`MODIFICAÇÃO DINÂMICA: Algoritmo alterado de '${algoAntigo}' para '${novoAlgo}', Quantum de ${quantumAntigo} para ${novoQuantum} ticks.`);
  desenharGantt();
}

function atualizarDropdownTarefas() {
  const select = document.getElementById('selectTaskEdit');
  const valorAnterior = select.value;
  select.innerHTML = "";

  configSistema.tarefas.forEach(task => {
    const option = document.createElement('option');
    option.value = task.id;
    option.textContent = `Tarefa ${task.id} (${task.estado})`;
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
  document.getElementById('inputDurationEdit').value = task.tempoRestanteCPU;
  document.getElementById('inputDeadlineEdit').value = task.prazo;
}

// Permite modificar características/estado da tarefa em qualquer passo (Requisitos 3.1 e 3.4)
function aplicarModificacaoTarefa() {
  const taskId = document.getElementById('selectTaskEdit').value;
  const task = configSistema.tarefas.find(t => t.id === taskId);
  if (!task) return;

  if (task.estado === "CONCLUIDA") {
    alert(`Modificação inválida (Req. 3.4): A Tarefa '${task.id}' já completou suas 10 execuções e está concluída.`);
    return;
  }

  const novoEstado = document.getElementById('selectStateEdit').value;
  const novaDuracao = parseInt(document.getElementById('inputDurationEdit').value, 10);
  const novoPrazo = parseInt(document.getElementById('inputDeadlineEdit').value, 10);

  if (isNaN(novaDuracao) || novaDuracao <= 0 || isNaN(novoPrazo) || novoPrazo <= 0) {
    alert("Erro de Validação (Req. 3.4): Duração restante e Prazo devem ser maiores que zero.");
    return;
  }

  if (task.estado === "AGUARDANDO_INGRESSO" && novoEstado !== "PRONTA") {
    alert(`Modificação inválida (Req. 3.4): A Tarefa '${task.id}' ainda aguarda seu ingresso inicial (tick ${task.ingresso}).`);
    return;
  }

  salvarSnapshot();

  const estadoAntigo = task.estado;
  task.estado = novoEstado;
  task.tempoRestanteCPU = novaDuracao;
  task.prazo = novoPrazo;

  if (novoEstado === "ESPERANDO_PERIODO" && task.proximoIngresso <= configSistema.tickAtual) {
    task.proximoIngresso = task.inicioCicloAtual + task.periodo;
  }

  // Recalcula o deadline absoluto do ciclo em andamento para que o EDF reflita a mudança imediatamente
  if (task.estado === "PRONTA" || task.estado === "SUSPENSA") {
    task.deadlineAtual = task.inicioCicloAtual + novoPrazo;
    task.deadlinePerdidoRegistrado = configSistema.tickAtual > task.deadlineAtual;
    eventosGantt.push({ tick: task.deadlineAtual, taskId: task.id, tipo: "DEADLINE" });
  }

  log(`MODIFICAÇÃO MANUAL: Tarefa '${task.id}' alterada (${estadoAntigo} -> ${task.estado}, Restante=${novaDuracao}, Novo Deadline=${task.deadlineAtual}).`);
  atualizarDropdownTarefas();
  desenharGantt();
}

function log(mensagem) {
  const logBox = document.getElementById('logOutput');
  logBox.innerHTML += `<div>&gt; ${mensagem}</div>`;
  logBox.scrollTop = logBox.scrollHeight;
}