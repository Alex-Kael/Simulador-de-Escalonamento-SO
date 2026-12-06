// Identifica o prefixo de servidor a partir do ID: BS (Background), PS (Polling), DS (Deferrable) ou SS (Sporadic)
function detectarTipoServidor(id) {
  const match = String(id).trim().match(/^(BS|PS|DS|SS)\d+$/i);
  return match ? match[1].toUpperCase() : null;
}

// Converte um valor para inteiro apenas se a string representar estritamente um número inteiro
function parseIntEstrito(valor) {
  const str = String(valor ?? "").trim();
  if (!/^-?\d+$/.test(str)) return NaN;
  return parseInt(str, 10);
}

// Interpreta e valida a lista de instantes de chegada de uma tarefa esporádica, respeitando o período mínimo
function parsearEventosEsporadica(listaEventosStr, ingressoBase, periodoMinimo) {
  if (!listaEventosStr || listaEventosStr.trim().length === 0) {
    throw new Error("Tarefa esporádica (período < 0) deve informar os instantes em 'lista_eventos' (ex.: 0, 10, 22).");
  }

  const partes = listaEventosStr.split(',').map(s => s.trim()).filter(s => s.length > 0);
  if (partes.length === 0) {
    throw new Error("Lista de eventos da tarefa esporádica está vazia.");
  }

  // Valida cada instante usando conversão estrita de inteiros
  const valores = partes.map(p => {
    const val = parseIntEstrito(p);
    if (isNaN(val) || val < 0) {
      throw new Error(`Instante inválido ('${p}') na lista_eventos. Deve ser inteiro >= 0.`);
    }
    return val;
  });

  // Garante ordem crescente e espaçamento mínimo entre ocorrências consecutivas
  for (let i = 1; i < valores.length; i++) {
    if (valores[i] < valores[i - 1]) {
      throw new Error(`Os instantes em lista_eventos (${listaEventosStr}) devem estar em ordem crescente.`);
    }
    const intervalo = valores[i] - valores[i - 1];
    if (intervalo < periodoMinimo) {
      throw new Error(
        `Violação de período mínimo (Req. 1.3): intervalo entre ocorrências ${valores[i - 1]} e ${valores[i]} é ${intervalo}, menor que o período mínimo ${periodoMinimo}.`
      );
    }
  }

  // Se ingressoBase > 0 e a primeira ocorrência já é >= ingressoBase, os instantes já são absolutos (evita somar ingressoBase duas vezes)
  const jaSaoAbsolutos = ingressoBase > 0 && valores[0] >= ingressoBase;
  return jaSaoAbsolutos ? valores : valores.map(rel => ingressoBase + rel);
}

// Representa o Task Control Block (TCB) de tarefas periódicas, aperiódicas, esporádicas e servidores
class TCB {
  // Inicializa os atributos de controle, classificação de tipo e estado inicial da tarefa ou servidor
  constructor(id, cor, ingresso, duracao, periodo, prazo, listaEventos) {
    this.id = String(id).trim();
    this.cor = cor.startsWith('#') ? cor : `#${cor}`;
    this.ingresso = parseInt(ingresso, 10);
    this.duracao = parseInt(duracao, 10);
    this.periodo = parseInt(periodo, 10); // >0: periódica/servidor | 0: aperiódica | <0: esporádica
    this.prazo = parseInt(prazo, 10);
    this.listaEventos = listaEventos || "";

    // Classifica o tipo da tarefa com base no período e no padrão do ID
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

    // Controle específico para tarefas esporádicas
    this.periodoMinimo = (this.tipoTarefa === "ESPORADICA") ? Math.abs(this.periodo) : 0;
    this.instantesChegadaAbsolutos = (this.tipoTarefa === "ESPORADICA")
      ? parsearEventosEsporadica(this.listaEventos, this.ingresso, this.periodoMinimo)
      : [];
    this.indiceProximaChegada = 0;
    this.filaInstanciasEsporadica = [];

    // Controle específico para servidores (capacidade e reposições do Sporadic Server)
    this.capacidadeMaxima = (this.tipoTarefa === "SERVIDOR") ? this.duracao : 0;
    this.capacidadeRestante = (this.tipoTarefa === "SERVIDOR") ? this.duracao : 0;
    this.ssReposicoesPendentes = []; // [{ tickReposicao, quantidade }]
    this.ssInicioRajada = null;      // Tick em que a rajada ativa do SS começou
    this.ssConsumoAtual = 0;         // Capacidade consumida na rajada ativa do SS
    this.ssAtivo = false;            // Indica se o SS está ativo atendendo/aguardando fila aperiódica

    // Define o estado inicial conforme o tipo e o instante de ingresso
    if (this.tipoTarefa === "ESPORADICA") {
      this.estado = "AGUARDANDO_INGRESSO";
    } else {
      this.estado = (this.ingresso === 0) ? "PRONTA" : "AGUARDANDO_INGRESSO";
    }

    this.tempoRestanteCPU = this.duracao;
    this.inicioCicloAtual = this.ingresso;
    // Evita recarga indevida de servidores no Tick 1 quando ingresso === 0
    this.proximoIngresso = (this.tipoTarefa === "SERVIDOR" && this.ingresso === 0)
      ? this.periodo
      : this.ingresso;
    this.deadlineAtual = this.ingresso + this.prazo;
    this.deadlinePerdidoRegistrado = false;
    this.execucoesConcluidas = 0;

    // Controle de execução e preempção nas CPUs
    this.cpuAtual = -1;
    this.ticksExecutadosContinuos = 0;
    this.sofreuPreempcaoQuantum = false;
  }
}

// Verifica se uma tarefa já concluiu todas as suas execuções previstas ou foi rejeitada
function tarefaEstaConcluida(t) {
  if (t.tipoTarefa === "PERIODICA") {
    return t.estado === "CONCLUIDA" || t.execucoesConcluidas >= 10;
  }
  if (t.tipoTarefa === "APERIODICA") {
    return t.estado === "CONCLUIDA" || t.estado === "REJEITADA";
  }
  if (t.tipoTarefa === "ESPORADICA") {
    return (t.estado === "CONCLUIDA" || t.estado === "REJEITADA") &&
           t.indiceProximaChegada >= t.instantesChegadaAbsolutos.length;
  }
  return false;
}

// Realiza ordenação natural e case-insensitive para IDs em string (ex.: "T2" < "T10")
function compararIds(idA, idB) {
  return String(idA).localeCompare(String(idB), undefined, {
    numeric: true,
    sensitivity: 'base'
  });
}

// Estratégias de escalonamento (RM e EDF) com função de prioridade e teste de escalonabilidade
const Escalonadores = {
  RM: {
    nome: "Rate Monotonic",
    // Prioriza a tarefa de menor período
    comparar: (a, b) => a.periodo - b.periodo,
    // Executa o teste de escalonabilidade para RM em 1 CPU (Liu & Layland / RTA) ou múltiplas CPUs (RTA Global)
    testarEscalonabilidade({ escalonaveis, qtdCpus, uTotalSistema, prazoMenorQuePeriodo, detalhes }) {
      const nTarefasEscalona = escalonaveis.length;

      if (qtdCpus === 1) {
        // Critério suficiente de Liu & Layland para 1 CPU
        const limiteLL = nTarefasEscalona * (Math.pow(2, 1 / nTarefasEscalona) - 1);
        if (!prazoMenorQuePeriodo && uTotalSistema <= limiteLL + 1e-9) {
          return {
            escalonavel: true,
            nivel: "ok",
            mensagem: `ESCALONÁVEL (RM - Liu & Layland): U_total = ${(uTotalSistema * 100).toFixed(1)}% <= Limite ${(limiteLL * 100).toFixed(1)}% (1 CPU).`,
            detalhes
          };
        }

        // Teste exato por Análise de Tempo de Resposta (RTA)
        const ordenadasRM = [...escalonaveis].sort((a, b) => a.t - b.t);
        let rtaPassou = true;
        for (let i = 0; i < ordenadasRM.length; i++) {
          const ti = ordenadasRM[i];
          let r = ti.c;
          let iter = 0;
          while (iter < 1000) {
            let interferencia = 0;
            for (let j = 0; j < ordenadasRM.length; j++) {
              if (j === i) continue;
              const tj = ordenadasRM[j];
              if (tj.t <= ti.t) {
                interferencia += Math.ceil(r / tj.t) * tj.c;
              }
            }
            const rNovo = ti.c + interferencia;
            if (rNovo === r) break;
            r = rNovo;
            if (r > ti.d) {
              rtaPassou = false;
              break;
            }
            iter++;
          }
          if (r > ti.d || iter >= 1000) {
            rtaPassou = false;
            break;
          }
        }

        if (rtaPassou) {
          return {
            escalonavel: true,
            nivel: "ok",
            mensagem: `ESCALONÁVEL (RM - Teste Exato RTA): U_total = ${(uTotalSistema * 100).toFixed(1)}% aprovado na Análise de Tempo de Resposta (1 CPU).`,
            detalhes
          };
        }

        return {
          escalonavel: false,
          nivel: "fail",
          mensagem: `NÃO ESCALONÁVEL (RM - Falha no Teste RTA): U_total = ${(uTotalSistema * 100).toFixed(1)}% excede o tempo de resposta garantido para os prazos informados (1 CPU).`,
          detalhes
        };
      }

      // Multiprocessador Global RM (m > 1): RTA Global de Bertogna & Cirinei (2007)
      const ordenadasRM = [...escalonaveis].sort((a, b) => a.t - b.t);
      const rCalculado = new Array(ordenadasRM.length).fill(null);
      let rtaGlobalPassou = true;

      for (let i = 0; i < ordenadasRM.length; i++) {
        const ti = ordenadasRM[i];
        let r = ti.c;
        let iter = 0;

        while (iter < 1000) {
          let interferencia = 0;
          const limiteInterferencia = r - ti.c + 1;

          for (let j = 0; j < ordenadasRM.length; j++) {
            if (j === i) continue;
            const tj = ordenadasRM[j];
            if (tj.t <= ti.t) {
              const rjUpper = (tj.t < ti.t && rCalculado[j] !== null) ? rCalculado[j] : tj.d;
              const janelaCarry = r + rjUpper - tj.c;
              const nJobs = Math.max(0, Math.floor(janelaCarry / tj.t));
              const resto = Math.max(0, janelaCarry - nJobs * tj.t);
              const wj = nJobs * tj.c + Math.min(tj.c, resto);
              interferencia += Math.min(wj, limiteInterferencia);
            }
          }

          const rNovo = ti.c + Math.floor(interferencia / qtdCpus);
          if (rNovo === r) break;
          r = rNovo;
          if (r > ti.d) {
            rtaGlobalPassou = false;
            break;
          }
          iter++;
        }

        if (r > ti.d || iter >= 1000) {
          rtaGlobalPassou = false;
          break;
        }
        rCalculado[i] = r;
      }

      if (rtaGlobalPassou) {
        return {
          escalonavel: true,
          nivel: "ok",
          mensagem: `ESCALONÁVEL (Global RM - RTA Bertogna & Cirinei): U_total = ${(uTotalSistema * 100).toFixed(1)}% aprovado para ${qtdCpus} CPUs.`,
          detalhes
        };
      }

      return {
        escalonavel: false,
        nivel: "fail",
        mensagem: `NÃO ESCALONÁVEL (Global RM - Falha na RTA Multiprocessador): U_total = ${(uTotalSistema * 100).toFixed(1)}% não garante cumprimento dos prazos em ${qtdCpus} CPUs.`,
        detalhes
      };
    }
  },

  EDF: {
    nome: "Earliest Deadline First",
    // Prioriza a tarefa com menor deadline absoluto atual
    comparar: (a, b) => a.deadlineAtual - b.deadlineAtual,
    // Executa o teste de escalonabilidade para EDF em 1 CPU (Liu & Layland / Densidade / DBF) ou múltiplas CPUs (GFB / Baker / BCL)
    testarEscalonabilidade({
      escalonaveis,
      qtdCpus,
      uTotalSistema,
      dTotal,
      maxUtilIndividual,
      maxDensidadeIndividual,
      prazoMenorQuePeriodo,
      detalhes
    }) {
      if (qtdCpus === 1) {
        if (!prazoMenorQuePeriodo && uTotalSistema <= 1.0 + 1e-9) {
          return {
            escalonavel: true,
            nivel: "ok",
            mensagem: `ESCALONÁVEL (EDF - Liu & Layland): U_total = ${(uTotalSistema * 100).toFixed(1)}% <= 100.0% (1 CPU).`,
            detalhes
          };
        }
        if (dTotal <= 1.0 + 1e-9) {
          return {
            escalonavel: true,
            nivel: "ok",
            mensagem: `ESCALONÁVEL (EDF - Densidade): Δ_total = ${(dTotal * 100).toFixed(1)}% <= 100.0% (1 CPU).`,
            detalhes
          };
        }

        // Teste exato por Função de Demanda de Processador (DBF) quando D < T
        if (uTotalSistema < 1.0 - 1e-9) {
          const numerador = escalonaveis.reduce((acc, tk) => acc + Math.max(0, tk.t - tk.d) * tk.u, 0);
          const lMax = Math.min(50000, Math.ceil(numerador / (1 - uTotalSistema)));
          const pontosDeadline = new Set();
          for (const tk of escalonaveis) {
            for (let d = tk.d; d <= lMax; d += tk.t) {
              pontosDeadline.add(d);
              if (pontosDeadline.size > 50000) break;
            }
          }
          if (pontosDeadline.size <= 50000) {
            let dbfPassou = true;
            for (const L of pontosDeadline) {
              let demanda = 0;
              for (const tk of escalonaveis) {
                if (L >= tk.d) {
                  demanda += (Math.floor((L - tk.d) / tk.t) + 1) * tk.c;
                }
              }
              if (demanda > L) {
                dbfPassou = false;
                break;
              }
            }
            if (dbfPassou) {
              return {
                escalonavel: true,
                nivel: "ok",
                mensagem: `ESCALONÁVEL (EDF - Teste Exato DBF): U_total = ${(uTotalSistema * 100).toFixed(1)}% aprovado no Critério de Demanda de Processador (1 CPU).`,
                detalhes
              };
            }
          }
        }

        return {
          escalonavel: false,
          nivel: "fail",
          mensagem: `NÃO ESCALONÁVEL (EDF - 1 CPU): Δ_total = ${(dTotal * 100).toFixed(1)}% e Critério de Demanda de Processador (DBF) reprovado para os prazos informados.`,
          detalhes
        };
      }

      // Multiprocessador Global EDF (m > 1): critérios GFB, Densidade Baker/GFB e teste BCL
      const limiteGFB = qtdCpus - (qtdCpus - 1) * maxUtilIndividual;
      if (!prazoMenorQuePeriodo && uTotalSistema <= limiteGFB + 1e-9) {
        return {
          escalonavel: true,
          nivel: "ok",
          mensagem: `ESCALONÁVEL (Global EDF - GFB): U_total = ${(uTotalSistema * 100).toFixed(1)}% <= Limite Suficiente ${(limiteGFB * 100).toFixed(1)}% (${qtdCpus} CPUs).`,
          detalhes
        };
      }

      const limiteDensidadeGFB = qtdCpus - (qtdCpus - 1) * maxDensidadeIndividual;
      if (dTotal <= limiteDensidadeGFB + 1e-9) {
        return {
          escalonavel: true,
          nivel: "ok",
          mensagem: `ESCALONÁVEL (Global EDF - Densidade Baker/GFB): Δ_total = ${(dTotal * 100).toFixed(1)}% <= Limite Suficiente ${(limiteDensidadeGFB * 100).toFixed(1)}% (${qtdCpus} CPUs).`,
          detalhes
        };
      }

      // Teste BCL (Bertogna, Cirinei & Lipari) para EDF global
      let bclPassou = true;
      for (let k = 0; k < escalonaveis.length; k++) {
        const tk = escalonaveis[k];
        const dk = Math.min(tk.t, tk.d);
        const folgaK = dk - tk.c + 1;
        if (folgaK <= 0) {
          bclPassou = false;
          break;
        }
        let interferenciaTotal = 0;
        for (let i = 0; i < escalonaveis.length; i++) {
          if (i === k) continue;
          const ti = escalonaveis[i];
          const cargaI = Math.floor(dk / ti.t) * ti.c + Math.min(ti.c, dk % ti.t);
          interferenciaTotal += Math.min(cargaI, folgaK);
        }
        if (interferenciaTotal >= qtdCpus * folgaK) {
          bclPassou = false;
          break;
        }
      }

      if (bclPassou) {
        return {
          escalonavel: true,
          nivel: "ok",
          mensagem: `ESCALONÁVEL (Global EDF - Teste BCL): U_total = ${(uTotalSistema * 100).toFixed(1)}% aprovado na análise multiprocessador (${qtdCpus} CPUs).`,
          detalhes
        };
      }

      return {
        escalonavel: false,
        nivel: "fail",
        mensagem: `NÃO ESCALONÁVEL (Global EDF): U_total = ${(uTotalSistema * 100).toFixed(1)}%, Δ_total = ${(dTotal * 100).toFixed(1)}% não atende aos critérios suficientes GFB/Baker/BCL para ${qtdCpus} CPUs.`,
        detalhes
      };
    }
  }
};

// Políticas de ordenação da fila global de tarefas aperiódicas e esporádicas
const PoliticasAperiodicas = {
  FIFO: {
    nome: "FIFO (Ordem de Chegada)",
    // Ordena pelo instante de chegada do ciclo atual, desempatando pelo ID
    comparar: (a, b) => {
      if (a.inicioCicloAtual !== b.inicioCicloAtual) return a.inicioCicloAtual - b.inicioCicloAtual;
      return compararIds(a.id, b.id);
    }
  },
  EDF: {
    nome: "EDF (Menor Deadline)",
    // Ordena pelo menor deadline atual, desempatando pela ordem de chegada
    comparar: (a, b) => {
      if (a.deadlineAtual !== b.deadlineAtual) return a.deadlineAtual - b.deadlineAtual;
      return a.inicioCicloAtual - b.inicioCicloAtual;
    }
  },
  SJF: {
    nome: "SJF (Menor Duração)",
    // Ordena pelo menor tempo restante de CPU, desempatando pela ordem de chegada
    comparar: (a, b) => {
      if (a.tempoRestanteCPU !== b.tempoRestanteCPU) return a.tempoRestanteCPU - b.tempoRestanteCPU;
      return a.inicioCicloAtual - b.inicioCicloAtual;
    }
  }
};

// Estado global da simulação e históricos para visualização e retrocesso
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

// Avalia matematicamente a escalonabilidade de tarefas periódicas, servidores, aperiódicas e esporádicas
function executarTesteEscalonabilidade(listaTarefas, algoritmo, qtdCpus, tickAtual = 0) {
  const tarefasAtivas = listaTarefas.filter(t => !tarefaEstaConcluida(t));
  const qtdConcluidas = listaTarefas.length - tarefasAtivas.length;

  const periodicas = tarefasAtivas.filter(t => t.tipoTarefa === "PERIODICA");
  const servidoresFg = tarefasAtivas.filter(t => t.tipoTarefa === "SERVIDOR" && t.tipoServidor !== "BS");
  const servidoresBg = tarefasAtivas.filter(t => t.tipoTarefa === "SERVIDOR" && t.tipoServidor === "BS");
  const aperiodicas = tarefasAtivas.filter(t => t.tipoTarefa === "APERIODICA");
  const esporadicas = tarefasAtivas.filter(t => t.tipoTarefa === "ESPORADICA");

  const detalhes = [];
  let temAviso = false;

  if (qtdConcluidas > 0) {
    detalhes.push(`Concluídas/rejeitadas ignoradas: ${qtdConcluidas}`);
  }

  let uPeriodicas = 0;
  let uServidoresFg = 0;
  let uServidoresFgBanda = 0;
  let uEsporadicas = 0;
  let dEsporadicas = 0;
  let dTotal = 0;
  let maxUtilIndividual = 0;
  let maxDensidadeIndividual = 0;
  let prazoMenorQuePeriodo = false;

  const escalonaveis = [];

  // Calcula utilização e densidade das tarefas periódicas ativas
  periodicas.forEach(t => {
    const cEfetivo = Math.max(t.duracao, t.tempoRestanteCPU || 0);
    const u = cEfetivo / t.periodo;
    const d = cEfetivo / Math.min(t.periodo, t.prazo);
    if (t.prazo < t.periodo) prazoMenorQuePeriodo = true;
    uPeriodicas += u;
    dTotal += d;
    maxUtilIndividual = Math.max(maxUtilIndividual, u);
    maxDensidadeIndividual = Math.max(maxDensidadeIndividual, d);
    escalonaveis.push({
      id: String(t.id),
      c: cEfetivo,
      t: t.periodo,
      d: t.prazo,
      u,
      densidade: d
    });
    detalhes.push(`Periódica ${t.id}: U = ${cEfetivo}/${t.periodo} = ${(u * 100).toFixed(1)}% (D=${t.prazo})`);
  });

  // Calcula utilização e largura de banda dos servidores foreground ativos
  servidoresFg.forEach(s => {
    const cCarga = Math.max(s.duracao, s.capacidadeRestante || 0);
    const uCarga = cCarga / s.periodo;
    const uBanda = s.duracao / s.periodo;
    const d = cCarga / Math.min(s.periodo, s.prazo);
    if (s.prazo < s.periodo) prazoMenorQuePeriodo = true;
    uServidoresFg += uCarga;
    uServidoresFgBanda += uBanda;
    dTotal += d;
    maxUtilIndividual = Math.max(maxUtilIndividual, uCarga);
    maxDensidadeIndividual = Math.max(maxDensidadeIndividual, d);
    escalonaveis.push({
      id: String(s.id),
      c: cCarga,
      t: s.periodo,
      d: s.prazo,
      u: uCarga,
      densidade: d
    });
    detalhes.push(`Servidor ${s.id} (${s.tipoServidor}): Banda U_s = ${cCarga}/${s.periodo} = ${(uCarga * 100).toFixed(1)}%`);
  });

  servidoresBg.forEach(s => {
    detalhes.push(`Servidor ${s.id} (BS - Background): usa folga ociosa das CPUs (máx. 100%/servidor)`);
  });

  // Calcula carga teórica das tarefas esporádicas ativas
  let erroEsporadicaIndividual = null;
  esporadicas.forEach(e => {
    const cEfetivo = Math.max(e.duracao, e.tempoRestanteCPU || 0);
    const limiteJanela = Math.min(e.periodoMinimo, e.prazo);
    const u = cEfetivo / e.periodoMinimo;
    const d = cEfetivo / limiteJanela;
    uEsporadicas += u;
    dEsporadicas += d;
    if (cEfetivo > limiteJanela && !erroEsporadicaIndividual) {
      erroEsporadicaIndividual = `NÃO ESCALONÁVEL: Esporádica '${e.id}' exige C=${cEfetivo}, maior que min(período mínimo=${e.periodoMinimo}, prazo=${e.prazo}) = ${limiteJanela}.`;
    }
    detalhes.push(`Esporádica ${e.id}: U_max = ${cEfetivo}/${e.periodoMinimo} = ${(u * 100).toFixed(1)}%, Δ = ${(d * 100).toFixed(1)}% (${e.instantesChegadaAbsolutos.length} ocorrências)`);
  });

  // Avalia janela disponível das tarefas aperiódicas (já admitidas e agendadas)
  const aperiodicasAdmitidas = [];
  let erroAperiodicaIndividual = null;
  aperiodicas.forEach(a => {
    const aguardando = a.estado === "AGUARDANDO_INGRESSO";
    const cEfetivo = aguardando ? a.duracao : a.tempoRestanteCPU;
    const inicio = aguardando ? a.ingresso : Math.max(tickAtual, a.inicioCicloAtual);
    const fim = aguardando ? (a.ingresso + a.prazo) : a.deadlineAtual;
    const janela = fim - inicio;

    if (!aguardando) {
      aperiodicasAdmitidas.push({ id: String(a.id), c: cEfetivo, inicio, fim, janela });
      if ((janela <= 0 || cEfetivo > janela) && !erroAperiodicaIndividual) {
        erroAperiodicaIndividual = `NÃO ESCALONÁVEL: Aperiódica '${a.id}' exige ${cEfetivo} tick(s) em uma janela de ${janela} tick(s) (duração > prazo disponível).`;
      }
    } else if (janela <= 0 || cEfetivo > janela) {
      temAviso = true;
      detalhes.push(`Aviso Aperiódica ${a.id} (agendada): C=${cEfetivo} > D=${janela} (será rejeitada na chegada em t=${a.ingresso})`);
      return;
    }

    const densPct = janela > 0 ? ((cEfetivo / janela) * 100).toFixed(1) : "∞";
    const statusTxt = aguardando ? "agendada" : "ativa";
    detalhes.push(`Aperiódica ${a.id} (${statusTxt}): C = ${cEfetivo}, Janela = ${janela}, Δ = ${densPct}%`);
  });

  const uTotalSistema = uPeriodicas + uServidoresFg;
  const totalServidores = servidoresFg.length + servidoresBg.length;
  const nTarefasEscalona = escalonaveis.length;

  // Exige pelo menos um servidor configurado se houver aperiódicas ou esporádicas ativas
  if ((aperiodicas.length > 0 || esporadicas.length > 0) && totalServidores === 0) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: "NÃO ESCALONÁVEL: Existem tarefas aperiódicas/esporádicas ativas, mas nenhum servidor (BS/PS/DS/SS) foi configurado para atendê-las (Req. 1.1).",
      detalhes
    };
  }

  // Verifica viabilidade individual (nenhuma tarefa/servidor pode exigir > 100% de 1 CPU)
  if (maxDensidadeIndividual > 1.0 + 1e-9) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: `NÃO ESCALONÁVEL: Uma tarefa periódica ou servidor possui densidade individual maior que 100% de uma CPU (${(maxDensidadeIndividual * 100).toFixed(1)}%).`,
      detalhes
    };
  }
  if (erroEsporadicaIndividual) {
    return { escalonavel: false, nivel: "fail", mensagem: erroEsporadicaIndividual, detalhes };
  }
  if (erroAperiodicaIndividual) {
    return { escalonavel: false, nivel: "fail", mensagem: erroAperiodicaIndividual, detalhes };
  }

  // Condição necessária de capacidade total nas CPUs (U_total <= qtdCpus)
  if (uTotalSistema > qtdCpus + 1e-9) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: `NÃO ESCALONÁVEL (Sobrecarga): Utilização total U = ${(uTotalSistema * 100).toFixed(1)}% excede a capacidade de ${qtdCpus} CPU(s) (${qtdCpus * 100}%).`,
      detalhes
    };
  }

  // Calcula banda efetiva disponível nos servidores (incluindo folga ociosa para Background Server)
  const folgaOciosa = Math.max(0, qtdCpus - uTotalSistema);
  const bandaBgDisponivel = servidoresBg.length > 0 ? Math.min(servidoresBg.length, folgaOciosa) : 0;
  const bandaTotalServidores = Math.min(qtdCpus, uServidoresFgBanda + bandaBgDisponivel);

  // Emite aviso se o pior caso teórico das esporádicas exceder a banda dos servidores (validação final ocorre na chegada)
  if (esporadicas.length > 0) {
    if (uEsporadicas > bandaTotalServidores + 1e-9) {
      temAviso = true;
      detalhes.push(
        `Aviso: taxa máxima teórica das esporádicas (${(uEsporadicas * 100).toFixed(1)}%) excede a banda dos servidores (${(bandaTotalServidores * 100).toFixed(1)}%). Ocorrências serão validadas dinamicamente na chegada.`
      );
    } else if (dEsporadicas > bandaTotalServidores + 1e-9) {
      temAviso = true;
      detalhes.push(
        `Aviso: densidade máxima teórica das esporádicas (${(dEsporadicas * 100).toFixed(1)}%) excede a banda dos servidores (${(bandaTotalServidores * 100).toFixed(1)}%). Ocorrências serão validadas dinamicamente na chegada.`
      );
    }
  }

  // Verifica se há banda disponível para aperiódicas já admitidas
  if (aperiodicasAdmitidas.length > 0 && bandaTotalServidores <= 1e-9) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: "NÃO ESCALONÁVEL: Não há banda de servidor nem folga ociosa disponível para atender às tarefas aperiódicas.",
      detalhes
    };
  }

  if (nTarefasEscalona === 0) {
    return {
      escalonavel: true,
      nivel: temAviso ? "warn" : "ok",
      mensagem: `ESCALONÁVEL (${algoritmo}): Nenhuma tarefa periódica/servidor foreground ativo pendente (${qtdCpus} CPU(s)).`,
      detalhes
    };
  }

  // Delega o critério específico ao escalonador selecionado
  const escalonador = Escalonadores[algoritmo];
  if (!escalonador || typeof escalonador.testarEscalonabilidade !== "function") {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: `NÃO ESCALONÁVEL: Algoritmo '${algoritmo}' não possui teste de escalonabilidade implementado.`,
      detalhes
    };
  }

  const resultadoBase = escalonador.testarEscalonabilidade({
    escalonaveis,
    qtdCpus,
    uTotalSistema,
    dTotal,
    maxUtilIndividual,
    maxDensidadeIndividual,
    prazoMenorQuePeriodo,
    detalhes
  });

  if (resultadoBase.escalonavel && temAviso) {
    return {
      ...resultadoBase,
      nivel: "warn",
      mensagem: `${resultadoBase.mensagem} [Aviso: carga teórica aperiódica/esporádica sujeita a admissão dinâmica na chegada]`
    };
  }

  return resultadoBase;
}

// Atualiza o painel HTML que exibe o resultado e os detalhes do teste de escalonabilidade
function atualizarPainelEscalonabilidade(resultado) {
  const box = document.getElementById('schedulabilityOutput');
  if (!box) return;
  box.className = "sched-box" + (resultado.nivel === "fail" ? " fail" : resultado.nivel === "warn" ? " warn" : "");
  box.innerHTML = `<strong>${resultado.mensagem}</strong><br><small>${resultado.detalhes.join(" &nbsp;|&nbsp; ")}</small>`;
}

// Testa dinamicamente na chegada se os servidores ativos possuem capacidade suficiente para admitir uma instância aperiódica ou esporádica
function testarAdmissaoDinamicaServidor(instancia, tempoAtual, tarefasSistema, qtdCpus) {
  const servidoresAtivos = tarefasSistema.filter(
    t => t.tipoTarefa === "SERVIDOR" && t.estado !== "SUSPENSA"
  );

  if (servidoresAtivos.length === 0) {
    return {
      aceita: false,
      motivo: "Nenhum servidor ativo (BS/PS/DS/SS) disponível para atender a tarefa."
    };
  }

  const dAbs = instancia.deadlineAbsoluto;
  const dRel = dAbs - tempoAtual;
  const computacao = instancia.duracao;

  // Regra física básica: uma instância é atendida por no máximo 1 servidor por vez
  if (dRel <= 0 || computacao > dRel) {
    return {
      aceita: false,
      motivo: `C (${computacao}) > D disponível (${dRel})`
    };
  }

  // Calcula utilização da base (periódicas + servidores foreground) para estimar folga do Background Server
  let uBase = 0;
  tarefasSistema.forEach(t => {
    if (tarefaEstaConcluida(t) || t.estado === "SUSPENSA") return;
    if (t.tipoTarefa === "PERIODICA") {
      uBase += Math.max(t.duracao, t.tempoRestanteCPU || 0) / t.periodo;
    } else if (t.tipoTarefa === "SERVIDOR" && t.tipoServidor !== "BS") {
      uBase += Math.max(t.duracao, t.capacidadeRestante || 0) / t.periodo;
    }
  });
  const folgaOciosa = Math.max(0, qtdCpus - uBase);

  // Soma a demanda já comprometida na fila dos servidores com deadline <= dAbs mais a nova instância
  let demanda = computacao;
  tarefasSistema.forEach(job => {
    if (job.tipoTarefa !== "APERIODICA" && job.tipoTarefa !== "ESPORADICA") return;
    if (job.estado !== "PRONTA" && job.estado !== "EXECUTANDO") return;
    if (job.deadlineAtual <= dAbs) {
      demanda += job.tempoRestanteCPU;
    }
    if (job.tipoTarefa === "ESPORADICA" && job.filaInstanciasEsporadica.length > 0) {
      job.filaInstanciasEsporadica.forEach(oc => {
        if (oc.deadline <= dAbs) {
          demanda += job.duracao;
        }
      });
    }
  });

  // Calcula a capacidade efetiva projetada de cada servidor na janela [tempoAtual, dAbs)
  let capacidadeDisponivel = 0;
  for (const srv of servidoresAtivos) {
    if (srv.ingresso >= dAbs) continue;

    const janelaSrv = dAbs - Math.max(tempoAtual, srv.ingresso);
    if (janelaSrv <= 0) continue;

    if (srv.tipoServidor === "BS") {
      capacidadeDisponivel += Math.min(janelaSrv, folgaOciosa * janelaSrv);
    } else if (srv.tipoServidor === "PS" || srv.tipoServidor === "DS") {
      let capSrv = 0;
      let proxRecarga;

      if (tempoAtual < srv.ingresso) {
        proxRecarga = srv.ingresso;
      } else {
        capSrv += Math.min(srv.capacidadeRestante, janelaSrv);
        proxRecarga = srv.proximoIngresso;
        if (proxRecarga <= tempoAtual) {
          const k = Math.floor((tempoAtual - srv.ingresso) / srv.periodo) + 1;
          proxRecarga = srv.ingresso + k * srv.periodo;
        }
      }

      while (proxRecarga < dAbs) {
        capSrv += Math.min(srv.capacidadeMaxima, dAbs - proxRecarga);
        proxRecarga += srv.periodo;
      }

      capacidadeDisponivel += Math.min(janelaSrv, capSrv);
    } else if (srv.tipoServidor === "SS") {
      let capSrv = 0;

      if (tempoAtual < srv.ingresso) {
        capSrv += Math.min(srv.capacidadeMaxima, dAbs - srv.ingresso);
      } else {
        capSrv += Math.min(srv.capacidadeRestante, janelaSrv);

        // Considera reposições já agendadas que ocorrerão antes do deadline
        srv.ssReposicoesPendentes.forEach(r => {
          if (r.tickReposicao < dAbs) {
            capSrv += Math.min(r.quantidade, dAbs - r.tickReposicao);
          }
        });

        // Considera reposição futura referente à rajada ainda em andamento
        if (srv.ssConsumoAtual > 0 && srv.ssInicioRajada !== null) {
          const tickRepAtual = srv.ssInicioRajada + srv.periodo;
          if (tickRepAtual < dAbs) {
            capSrv += Math.min(srv.ssConsumoAtual, dAbs - tickRepAtual);
          }
        }
      }

      capacidadeDisponivel += Math.min(janelaSrv, capSrv);
    }
  }

  // Limita a capacidade pela execução física máxima das CPUs no intervalo
  capacidadeDisponivel = Math.min(capacidadeDisponivel, qtdCpus * dRel);

  if (demanda <= capacidadeDisponivel + 1e-9) {
    return {
      aceita: true,
      motivo: `Demanda ${demanda.toFixed(1)} <= Capacidade servidores ${capacidadeDisponivel.toFixed(1)} até t=${dAbs}`
    };
  }

  return {
    aceita: false,
    motivo: `Demanda ${demanda.toFixed(1)} > Capacidade servidores ${capacidadeDisponivel.toFixed(1)} até t=${dAbs}`
  };
}

// Inicializa o cenário padrão e os listeners da interface quando o DOM termina de carregar
window.addEventListener('DOMContentLoaded', () => {
  carregarCenarioPadrao();
  conectarEventos();
});

// Registra os eventos iniciais de ingresso e deadline no tick 0 para tarefas periódicas e servidores
function registrarEventosIniciaisTickZero(tarefas) {
  tarefas.forEach(t => {
    if (t.tipoTarefa === "PERIODICA" && t.ingresso === 0) {
      eventosGantt.push({ tick: 0, taskId: t.id, tipo: "INGRESSO" });
      eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
    } else if (t.tipoTarefa === "SERVIDOR" && t.ingresso === 0) {
      eventosGantt.push({ tick: 0, taskId: t.id, tipo: "INGRESSO" });
      if (t.tipoServidor !== "BS") {
        eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
      }
    }
    // Aperiódicas e esporádicas entram via teste de admissão dinâmico em avancarTick
  });
}

// Atualiza o texto do elemento de interface que mostra o nome do arquivo de configuração carregado
function atualizarNomeArquivoExibido(nome) {
  const el = document.getElementById('fileNameDisplay');
  if (el) el.textContent = nome;
}

// Carrega o cenário padrão de demonstração com tarefas periódicas, servidor, aperiódica e esporádica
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

  // Valida escalonabilidade inicial e atualiza o painel
  const teste = executarTesteEscalonabilidade(tarefasIniciais, configSistema.algoritmo, configSistema.qtdCpus, 0);
  atualizarPainelEscalonabilidade(teste);

  configSistema.tarefas = tarefasIniciais;
  configSistema.tarefas.sort((a, b) => compararIds(b.id, a.id));
  registrarEventosIniciaisTickZero(configSistema.tarefas);

  atualizarNomeArquivoExibido("Cenário padrão");
  document.getElementById('logOutput').innerHTML = "";
  log(`Sistema inicializado (Projeto B): Algoritmo=${configSistema.algoritmo}, Quantum=${configSistema.quantum}, CPUs=${configSistema.qtdCpus}, Política Fila=${configSistema.politicaAperiodica}`);
  log(`Teste de Escalonabilidade: ${teste.mensagem}`);

  atualizarCamposGlobaisGUI();
  atualizarDropdownTarefas();
  atualizarMetricasCPUs();
  desenharGantt();
}

// Reinicia a simulação para o estado inicial do último arquivo carregado ou do cenário padrão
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

// Conecta os botões e controles da interface aos seus respectivos manipuladores de eventos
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

// Lê o arquivo de configuração selecionado pelo usuário e aplica seu conteúdo à simulação
function carregarArquivoConfig(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  // Processa o texto assim que a leitura assíncrona do arquivo é concluída
  reader.onload = function(evt) {
    try {
      const conteudo = evt.target.result;
      parseConfigFile(conteudo);
      ultimoConteudoTexto = conteudo;
      atualizarNomeArquivoExibido(file.name);
      log(`Arquivo '${file.name}' carregado e aprovado no Teste de Escalonabilidade! Algoritmo: ${configSistema.algoritmo}, Quantum: ${configSistema.quantum}, CPUs: ${configSistema.qtdCpus}`);

      document.getElementById('btnStep').disabled = false;
      document.getElementById('btnRunAll').disabled = false;
      document.getElementById('btnBack').disabled = true;

      atualizarCamposGlobaisGUI();
      atualizarDropdownTarefas();
      atualizarMetricasCPUs();
      desenharGantt();
    } catch (err) {
      alert(`Erro no Arquivo de Configuração: ${err.message}`);
      log(`ERRO DE CONFIGURAÇÃO (${file.name}): ${err.message}`);
    }
  };
  reader.readAsText(file);
  e.target.value = "";
}

// Faz o parsing e a validação do arquivo texto de configuração e executa a admissão incremental das tarefas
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

  // Lê e valida os parâmetros globais da primeira linha
  const pGlobal = linhasValidas[0].split(';');
  if (pGlobal.length < 3) {
    throw new Error("Linha 1 inválida. Formato esperado: algoritmo; quantum; qtde_cpus");
  }

  const algo = pGlobal[0].trim().toUpperCase();
  const quantum = parseIntEstrito(pGlobal[1]);
  const qtdCpus = parseIntEstrito(pGlobal[2]);

  if (!Escalonadores[algo]) {
    throw new Error(`Algoritmo '${pGlobal[0].trim()}' não suportado. Use RM ou EDF.`);
  }
  if (isNaN(quantum) || quantum < 0) {
    throw new Error(`Quantum inválido ('${pGlobal[1].trim()}'). Deve ser um inteiro >= 0.`);
  }
  if (isNaN(qtdCpus) || qtdCpus < 1) {
    throw new Error(`Quantidade de CPUs inválida ('${pGlobal[2].trim()}'). Deve ser um inteiro >= 1.`);
  }

  const tarefasLidas = [];
  const idsRegistrados = new Set();
  const coresRegistradas = new Set();

  // Lê e valida cada tarefa/servidor a partir da segunda linha
  for (let i = 1; i < linhasValidas.length; i++) {
    const pTask = linhasValidas[i].split(';');
    if (pTask.length < 6) {
      throw new Error(`Linha ${i + 1} incompleta. Esperado: id;cor;ingresso;duracao;periodo;prazo;[eventos]`);
    }

    const id = String(pTask[0]).trim();
    const cor = pTask[1].trim();
    const ingresso = parseIntEstrito(pTask[2]);
    const duracao = parseIntEstrito(pTask[3]);
    const periodo = parseIntEstrito(pTask[4]);
    const prazo = parseIntEstrito(pTask[5]);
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

    const corNormalizada = (cor.startsWith('#') ? cor : `#${cor}`).toUpperCase();
    if (coresRegistradas.has(corNormalizada)) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Cor duplicada '${corNormalizada}'. Cada tarefa deve possuir uma cor diferente (Req. 2.1).`);
    }
    coresRegistradas.add(corNormalizada);

    if (isNaN(ingresso) || ingresso < 0) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Instante de ingresso inválido ('${pTask[2].trim()}'). Deve ser um inteiro >= 0.`);
    }
    if (isNaN(duracao) || duracao <= 0) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Duração inválida ('${pTask[3].trim()}'). Deve ser um inteiro > 0.`);
    }
    if (isNaN(periodo)) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Período inválido ('${pTask[4].trim()}'). Use inteiro >0 periódica/servidor, 0 aperiódica, <0 esporádica.`);
    }
    if (isNaN(prazo) || prazo <= 0) {
      throw new Error(`Linha ${i + 1} (Tarefa ${id}): Prazo inválido ('${pTask[5].trim()}'). Deve ser um inteiro > 0.`);
    }

    if (detectarTipoServidor(id) && periodo <= 0) {
      throw new Error(`Linha ${i + 1} (Servidor ${id}): Servidores devem ser configurados como tarefas periódicas (período > 0).`);
    }

    const task = new TCB(id, corNormalizada, ingresso, duracao, periodo, prazo, eventos);
    tarefasLidas.push(task);
  }

  // Admissão incremental de periódicas e servidores na ordem do arquivo; aperiódicas e esporádicas são agendadas para teste na chegada
  const baseAceita = [];
  const tarefasAceitas = [];
  const logAdmissao = [];

  for (const t of tarefasLidas) {
    if (t.tipoTarefa === "PERIODICA" || t.tipoTarefa === "SERVIDOR") {
      const candidato = [...baseAceita, t];
      const res = executarTesteEscalonabilidade(candidato, algo, qtdCpus, 0);
      if (res.escalonavel) {
        baseAceita.push(t);
        tarefasAceitas.push(t);
        logAdmissao.push(`ACEITA (${t.tipoTarefa}): '${t.id}'`);
      } else {
        logAdmissao.push(`REJEITADA (${t.tipoTarefa}): '${t.id}' — ${res.mensagem}`);
      }
    } else {
      // Mantém aguardando ingresso para passar pelo teste de admissão dinâmico no tick de chegada
      t.estado = "AGUARDANDO_INGRESSO";
      tarefasAceitas.push(t);
      const detalheChegada = t.tipoTarefa === "ESPORADICA"
        ? `ocorrências em [${t.instantesChegadaAbsolutos.join(", ")}]`
        : `chegada em t=${t.ingresso}`;
      logAdmissao.push(`AGENDADA (${t.tipoTarefa}): '${t.id}' (${detalheChegada}) — será testada na chegada.`);
    }
  }

  const resultadoFinal = executarTesteEscalonabilidade(tarefasAceitas, algo, qtdCpus, 0);
  atualizarPainelEscalonabilidade(resultadoFinal);

  document.getElementById('logOutput').innerHTML = "";
  log(`Teste de Escalonabilidade (Base): ${resultadoFinal.mensagem}`);
  logAdmissao.forEach(msg => log(`   [Admissão] ${msg}`));
  resultadoFinal.detalhes.forEach(d => log(`   • ${d}`));

  configSistema.algoritmo = algo;
  configSistema.quantum = quantum;
  configSistema.qtdCpus = qtdCpus;
  configSistema.tarefas = tarefasAceitas;
  configSistema.tickAtual = 0;
  historicoEstados = [];
  historicoExecucaoGantt = [];
  eventosGantt = [];

  configSistema.tarefas.sort((a, b) => compararIds(b.id, a.id));
  registrarEventosIniciaisTickZero(configSistema.tarefas);
}

// Compara duas tarefas elegíveis para a CPU usando a prioridade do algoritmo e os critérios determinísticos de desempate
function compararDeterministico(a, b, tarefasExecutandoAnterior, cpuAtual) {
  // Background Server possui sempre a menor prioridade (executa apenas em ociosidade)
  const aIsBg = a.tipoServidor === "BS";
  const bIsBg = b.tipoServidor === "BS";
  if (aIsBg !== bIsBg) return aIsBg ? 1 : -1;

  // Critério principal do escalonador ativo (RM: menor período; EDF: menor deadlineAtual)
  const compBase = Escalonadores[configSistema.algoritmo].comparar(a, b);
  if (compBase !== 0) return compBase;

  // Desempate 1: prioriza quem já estava executando no tick anterior (evita troca de contexto)
  const aEstavaNaCpuAtual = !a.sofreuPreempcaoQuantum && tarefasExecutandoAnterior[cpuAtual]?.id === a.id;
  const bEstavaNaCpuAtual = !b.sofreuPreempcaoQuantum && tarefasExecutandoAnterior[cpuAtual]?.id === b.id;
  if (aEstavaNaCpuAtual !== bEstavaNaCpuAtual) return aEstavaNaCpuAtual ? -1 : 1;

  const aEstavaEmAlgumaCpu = !a.sofreuPreempcaoQuantum && tarefasExecutandoAnterior.some(t => t?.id === a.id);
  const bEstavaEmAlgumaCpu = !b.sofreuPreempcaoQuantum && tarefasExecutandoAnterior.some(t => t?.id === b.id);
  if (aEstavaEmAlgumaCpu !== bEstavaEmAlgumaCpu) return aEstavaEmAlgumaCpu ? -1 : 1;

  // Desempate 2: menor prazo
  if (a.prazo !== b.prazo) return a.prazo - b.prazo;

  // Desempate 3: menor instante de ingresso
  if (a.ingresso !== b.ingresso) return a.ingresso - b.ingresso;

  // Desempate 4: menor duração
  if (a.duracao !== b.duracao) return a.duracao - b.duracao;

  return 0;
}

// Seleciona e remove da lista de candidatos a próxima tarefa ou servidor para a CPU atual, sorteando em caso de empate total
function selecionarProximaTarefa(candidatos, tarefasExecutandoAnterior, cpuAtual, tickAtual) {
  if (candidatos.length === 0) return null;

  candidatos.sort((a, b) => compararDeterministico(a, b, tarefasExecutandoAnterior, cpuAtual));

  const primeira = candidatos[0];
  const empatadasNoTopo = candidatos.filter(
    t => compararDeterministico(primeira, t, tarefasExecutandoAnterior, cpuAtual) === 0
  );

  let escolhida = primeira;

  // Em caso de empate após todos os critérios determinísticos, realiza sorteio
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

const MAX_SNAPSHOTS = 500;

// Salva um snapshot completo do estado atual da simulação para permitir retroceder ticks
function salvarSnapshot() {
  const snapshot = {
    tickAtual: configSistema.tickAtual,
    algoritmo: configSistema.algoritmo,
    quantum: configSistema.quantum,
    politicaAperiodica: configSistema.politicaAperiodica,
    tarefas: configSistema.tarefas.map(t => ({
      id: t.id,
      estado: t.estado,
      duracao: t.duracao,
      periodo: t.periodo,
      periodoMinimo: t.periodoMinimo,
      prazo: t.prazo,
      listaEventos: t.listaEventos,
      instantesChegadaAbsolutos: [...t.instantesChegadaAbsolutos],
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
      capacidadeMaxima: t.capacidadeMaxima,
      capacidadeRestante: t.capacidadeRestante,
      ssReposicoesPendentes: t.ssReposicoesPendentes.map(item => ({ ...item })),
      ssInicioRajada: t.ssInicioRajada,
      ssConsumoAtual: t.ssConsumoAtual,
      ssAtivo: t.ssAtivo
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

// Avança a simulação em um tick, processando chegadas, recargas de servidores, escalonamento, execução e atualização do Gantt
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

  // Identifica quais tarefas/servidores executaram no tick anterior em cada CPU (busca reversa)
  const tarefasExecutandoAnterior = new Array(configSistema.qtdCpus).fill(null);
  if (tick > 0) {
    for (let i = historicoExecucaoGantt.length - 1; i >= 0; i--) {
      const h = historicoExecucaoGantt[i];
      if (h.tick < tick - 1) break;
      if (h.tick === tick - 1 && h.cpu !== null && h.cpu !== undefined && h.taskId !== null && !h.viaServidor) {
        const taskAnterior = configSistema.tarefas.find(t => String(t.id) === String(h.taskId));
        if (taskAnterior && (taskAnterior.estado === "PRONTA" || taskAnterior.estado === "EXECUTANDO")) {
          tarefasExecutandoAnterior[h.cpu] = taskAnterior;
        }
      }
    }
  }

  // Atualiza primeiro periódicas e servidores para que recargas já estejam válidas no teste de admissão deste tick
  configSistema.tarefas.forEach(t => {
    // Ativação inicial e reativação periódica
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
        const releaseNominal = t.proximoIngresso;
        t.estado = "PRONTA";
        t.tempoRestanteCPU = t.duracao;
        t.inicioCicloAtual = releaseNominal;
        t.deadlineAtual = releaseNominal + t.prazo;
        t.deadlinePerdidoRegistrado = false;
        t.ticksExecutadosContinuos = 0;
        t.sofreuPreempcaoQuantum = false;
        eventosGantt.push({ tick: releaseNominal, taskId: t.id, tipo: "INGRESSO" });
        eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
        log(`Periódica '${t.id}' REATIVADA (Ingresso nominal: ${releaseNominal}, Deadline: ${t.deadlineAtual}).`);
      }
    }

    // Ativação e recarga de servidores (BS, PS, DS e SS)
    if (t.tipoTarefa === "SERVIDOR" && t.estado !== "SUSPENSA") {
      if (t.tipoServidor === "BS") {
        if (t.estado === "AGUARDANDO_INGRESSO" && tick >= t.ingresso) {
          t.estado = "PRONTA";
          eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
        }
      } else if (t.tipoServidor === "PS" || t.tipoServidor === "DS") {
        // Respeita o offset (ingresso): recarrega em ingresso, ingresso+T, ingresso+2T...
        if (tick >= t.ingresso) {
          const primeiraAtivacao = (t.estado === "AGUARDANDO_INGRESSO");
          const recargaPeriodica = (!primeiraAtivacao && tick >= t.proximoIngresso);
          if (primeiraAtivacao || recargaPeriodica) {
            const releaseNominal = primeiraAtivacao ? t.ingresso : t.proximoIngresso;
            t.capacidadeRestante = t.capacidadeMaxima;
            t.inicioCicloAtual = releaseNominal;
            t.deadlineAtual = releaseNominal + t.prazo;
            t.proximoIngresso = releaseNominal + t.periodo;
            t.estado = "PRONTA";
            t.ticksExecutadosContinuos = 0;
            eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
            eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
            log(`Servidor ${t.id} (${t.tipoServidor}) RECARREGADO: Capacidade=${t.capacidadeRestante}, Próxima recarga=${t.proximoIngresso}, Deadline=${t.deadlineAtual}.`);
          }
        }
      } else if (t.tipoServidor === "SS") {
        // Sporadic Server: inicia com capacidade cheia no ingresso e repõe cada parcela agendada no tick devido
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
            if (t.estado === "ESPERANDO_PERIODO") {
              t.estado = "PRONTA";
            }
            log(`Sporadic Server ${t.id} REPÔS +${somaReposta} de capacidade (Disponível: ${t.capacidadeRestante}/${t.capacidadeMaxima}).`);
          }
        }
      }
    }
  });

  // Processa chegada de tarefas aperiódicas e esporádicas via teste de admissão dinâmico
  configSistema.tarefas.forEach(t => {
    if (t.tipoTarefa === "APERIODICA") {
      if (t.estado === "AGUARDANDO_INGRESSO" && tick >= t.ingresso) {
        const dAbs = tick + t.prazo;
        const admissao = testarAdmissaoDinamicaServidor(
          { id: t.id, tipoTarefa: t.tipoTarefa, duracao: t.duracao, prazo: t.prazo, deadlineAbsoluto: dAbs },
          tick,
          configSistema.tarefas,
          configSistema.qtdCpus
        );

        if (admissao.aceita) {
          t.estado = "PRONTA";
          t.tempoRestanteCPU = t.duracao;
          t.inicioCicloAtual = tick;
          t.deadlineAtual = dAbs;
          t.deadlinePerdidoRegistrado = false;
          eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
          eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
          log(`[t=${tick}] Aperiódica '${t.id}' ACEITA na fila dos servidores (Duração: ${t.duracao}, Deadline: ${t.deadlineAtual} | ${admissao.motivo}).`);
        } else {
          t.estado = "REJEITADA";
          t.tempoRestanteCPU = 0;
          log(`[t=${tick}] Tarefa '${t.id}' (APERIODICA) REJEITADA no teste de escalabilidade: ${admissao.motivo}.`);
        }
      }
    }

    // Dispara ocorrências esporádicas exclusivamente pela lista instantesChegadaAbsolutos
    if (t.tipoTarefa === "ESPORADICA") {
      while (t.indiceProximaChegada < t.instantesChegadaAbsolutos.length &&
             tick >= t.instantesChegadaAbsolutos[t.indiceProximaChegada]) {
        const instanteChegada = t.instantesChegadaAbsolutos[t.indiceProximaChegada];
        const numeroOcorrencia = t.indiceProximaChegada + 1;
        t.indiceProximaChegada++;
        const novoDeadline = instanteChegada + t.prazo;

        const admissao = testarAdmissaoDinamicaServidor(
          { id: t.id, tipoTarefa: t.tipoTarefa, duracao: t.duracao, prazo: t.prazo, deadlineAbsoluto: novoDeadline },
          tick,
          configSistema.tarefas,
          configSistema.qtdCpus
        );

        if (!admissao.aceita) {
          log(`[t=${tick}] Tarefa '${t.id}' (ESPORADICA #${numeroOcorrencia}/${t.instantesChegadaAbsolutos.length}) REJEITADA no teste de escalabilidade: ${admissao.motivo}.`);

          if (t.estado === "AGUARDANDO_INGRESSO" || t.estado === "ESPERANDO_PERIODO") {
            if (t.indiceProximaChegada >= t.instantesChegadaAbsolutos.length) {
              t.estado = t.execucoesConcluidas > 0 ? "CONCLUIDA" : "REJEITADA";
            } else {
              t.estado = "ESPERANDO_PERIODO";
            }
          }
          continue;
        }

        eventosGantt.push({ tick: instanteChegada, taskId: t.id, tipo: "INGRESSO" });
        eventosGantt.push({ tick: novoDeadline, taskId: t.id, tipo: "DEADLINE" });

        if (t.estado === "AGUARDANDO_INGRESSO" || t.estado === "ESPERANDO_PERIODO") {
          t.estado = "PRONTA";
          t.tempoRestanteCPU = t.duracao;
          t.inicioCicloAtual = instanteChegada;
          t.deadlineAtual = novoDeadline;
          t.deadlinePerdidoRegistrado = false;
          log(`[t=${tick}] Esporádica '${t.id}' ACEITA e ATIVADA (Ocorrência ${numeroOcorrencia}/${t.instantesChegadaAbsolutos.length}, Deadline: ${t.deadlineAtual} | ${admissao.motivo}).`);
        } else {
          t.filaInstanciasEsporadica.push({ chegada: instanteChegada, deadline: novoDeadline });
          log(`[t=${tick}] Esporádica '${t.id}' ACEITA e enfileirou ocorrência ${numeroOcorrencia}/${t.instantesChegadaAbsolutos.length} (Deadline: ${novoDeadline} | ${admissao.motivo}).`);
        }
      }
    }
  });

  // Registra perdas de deadline e marcação visual de tarefas suspensas
  configSistema.tarefas.forEach(t => {
    if (t.tipoTarefa !== "SERVIDOR" &&
        (t.estado === "PRONTA" || t.estado === "EXECUTANDO") &&
        tick >= t.deadlineAtual && !t.deadlinePerdidoRegistrado) {
      t.deadlinePerdidoRegistrado = true;
      log(`ALERTA: Tarefa '${t.id}' (${t.tipoTarefa}) perdeu o prazo (Deadline Missed no tick ${tick})!`);
      eventosGantt.push({ tick: tick, taskId: t.id, tipo: "DEADLINE_MISS" });
    }

    if (t.estado === "SUSPENSA") {
      historicoExecucaoGantt.push({ tick: tick, cpu: null, taskId: t.id, estado: "SUSPENSA" });
    }
  });

  // Aplica preempção por expiração de quantum para periódicas e servidores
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

  // Monta e ordena a fila global de tarefas aperiódicas e esporádicas conforme a política configurada
  const politicaFn = PoliticasAperiodicas[configSistema.politicaAperiodica].comparar;
  let filaAperiodicaGlobal = configSistema.tarefas
    .filter(t => (t.tipoTarefa === "APERIODICA" || t.tipoTarefa === "ESPORADICA") &&
                 (t.estado === "PRONTA" || t.estado === "EXECUTANDO"))
    .sort(politicaFn);

  filaAperiodicaGlobal.forEach(t => {
    t.estado = "PRONTA";
    t.cpuAtual = -1;
  });

  // Regra do Dynamic Sporadic Server: ao sair de ocioso com capacidade cheia ou deadline expirado, atualiza deadline antes do escalonamento
  configSistema.tarefas.forEach(s => {
    if (s.tipoTarefa === "SERVIDOR" && s.tipoServidor === "SS" && s.estado !== "SUSPENSA" && tick >= s.ingresso) {
      if (filaAperiodicaGlobal.length === 0 || s.capacidadeRestante <= 0) {
        s.ssAtivo = false;
      } else if (!s.ssAtivo) {
        s.ssAtivo = true;
        if (s.ssInicioRajada === null &&
            (s.capacidadeRestante === s.capacidadeMaxima || s.deadlineAtual <= tick) &&
            s.inicioCicloAtual < tick) {
          s.inicioCicloAtual = tick;
          s.deadlineAtual = tick + s.prazo;
          eventosGantt.push({ tick: s.deadlineAtual, taskId: s.id, tipo: "DEADLINE" });
          log(`Sporadic Server '${s.id}' ativado a partir de ocioso: Deadline atualizado para ${s.deadlineAtual}.`);
        }
      }
    }
  });

  // Regra do Polling Server: descarta a capacidade restante se a fila aperiódica estiver vazia
  configSistema.tarefas.forEach(s => {
    if (s.tipoTarefa === "SERVIDOR" && s.tipoServidor === "PS" &&
        tick >= s.ingresso &&
        s.estado !== "SUSPENSA" && s.estado !== "AGUARDANDO_INGRESSO" &&
        s.capacidadeRestante > 0 &&
        filaAperiodicaGlobal.length === 0) {
      log(`Polling Server '${s.id}' descartou capacidade restante (${s.capacidadeRestante}) pois a fila aperiódica estava vazia.`);
      s.capacidadeRestante = 0;
      s.estado = "ESPERANDO_PERIODO";
      s.ticksExecutadosContinuos = 0;
    }
  });

  // Monta a lista de candidatos à CPU (periódicas prontas e servidores elegíveis com fila não vazia)
  let candidatosCPU = configSistema.tarefas.filter(t => {
    if (t.tipoTarefa === "PERIODICA") {
      return t.estado === "PRONTA" || t.estado === "EXECUTANDO";
    }
    if (t.tipoTarefa === "SERVIDOR" && t.estado !== "SUSPENSA" && t.estado !== "AGUARDANDO_INGRESSO" && tick >= t.ingresso) {
      if (filaAperiodicaGlobal.length === 0) return false;
      if (t.tipoServidor === "BS") return true;
      return t.capacidadeRestante > 0;
    }
    return false;
  });

  configSistema.tarefas.forEach(t => { t.cpuAtual = -1; });
  const servidoresExecutadosNesteTick = new Set();
  const tarefasExecutadasNesteTick = new Set();

  // Aloca e executa tarefas ou servidores em cada CPU disponível
  for (let cpu = 0; cpu < configSistema.qtdCpus; cpu++) {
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
    tarefasExecutadasNesteTick.add(String(escolhida.id));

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
      // Retira a tarefa do topo da fila global para atendimento exclusivo por este servidor neste tick
      const tarefaAtendida = filaAperiodicaGlobal.shift();
      servidoresExecutadosNesteTick.add(String(escolhida.id));

      tarefaAtendida.estado = "EXECUTANDO";
      tarefaAtendida.cpuAtual = cpu;

      log(`CPU ${cpu + 1}: Servidor '${escolhida.id}' (${escolhida.tipoServidor}) atendendo '${tarefaAtendida.id}' (${tarefaAtendida.tipoTarefa}, Restante: ${tarefaAtendida.tempoRestanteCPU}).`);

      historicoExecucaoGantt.push({
        tick: tick,
        cpu: cpu,
        taskId: escolhida.id,
        cor: escolhida.cor,
        estado: "EXECUTANDO",
        tipoTarefa: "SERVIDOR",
        tarefaAtendidaId: tarefaAtendida.id
      });

      historicoExecucaoGantt.push({
        tick: tick,
        cpu: cpu,
        taskId: tarefaAtendida.id,
        cor: tarefaAtendida.cor,
        estado: "EXECUTANDO",
        tipoTarefa: tarefaAtendida.tipoTarefa,
        viaServidor: escolhida.id
      });

      // Consome 1 tick da tarefa aperiódica/esporádica atendida e atualiza fila de ocorrências pendentes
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
        tarefaAtendida.estado = "PRONTA";
      }

      // Consome 1 tick de capacidade do servidor (exceto Background Server) e controla rajada do Sporadic Server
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
            escolhida.ssAtivo = false;
          }
          escolhida.estado = "ESPERANDO_PERIODO";
          escolhida.ticksExecutadosContinuos = 0;
        }
      }
    }
  }

  // Periódicas e servidores que não executaram neste tick voltam para PRONTA e zeram o contador contínuo de quantum
  configSistema.tarefas.forEach(t => {
    if ((t.tipoTarefa === "PERIODICA" || t.tipoTarefa === "SERVIDOR") && !tarefasExecutadasNesteTick.has(String(t.id))) {
      if (t.estado === "EXECUTANDO") {
        t.estado = "PRONTA";
      }
      t.ticksExecutadosContinuos = 0;
      t.sofreuPreempcaoQuantum = false;
    }
  });

  // Polling Server que não executou descarta capacidade restante se outro servidor esvaziou a fila neste tick
  configSistema.tarefas.forEach(s => {
    if (s.tipoTarefa === "SERVIDOR" && s.tipoServidor === "PS" &&
        tick >= s.ingresso &&
        s.estado !== "SUSPENSA" && s.estado !== "AGUARDANDO_INGRESSO" &&
        s.capacidadeRestante > 0 &&
        !servidoresExecutadosNesteTick.has(String(s.id)) &&
        filaAperiodicaGlobal.length === 0) {
      log(`Polling Server '${s.id}' descartou capacidade restante (${s.capacidadeRestante}) pois a fila aperiódica foi esvaziada por outro servidor.`);
      s.capacidadeRestante = 0;
      s.estado = "ESPERANDO_PERIODO";
      s.ticksExecutadosContinuos = 0;
    }
  });

  // Agenda reposição de capacidade para Sporadic Servers que interromperam uma rajada ativa neste tick
  configSistema.tarefas.forEach(s => {
    if (s.tipoTarefa === "SERVIDOR" && s.tipoServidor === "SS" &&
        !servidoresExecutadosNesteTick.has(String(s.id)) && s.ssConsumoAtual > 0) {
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

// Restaura o estado da simulação para o tick imediatamente anterior a partir do último snapshot salvo
function retrocederTick() {
  if (historicoEstados.length === 0) return;

  const ultimoEstado = historicoEstados.pop();
  configSistema.tickAtual = ultimoEstado.tickAtual;
  configSistema.algoritmo = ultimoEstado.algoritmo;
  configSistema.quantum = ultimoEstado.quantum;
  configSistema.politicaAperiodica = ultimoEstado.politicaAperiodica;

  // Trunca os históricos para descartar registros posteriores ao snapshot restaurado
  historicoExecucaoGantt.length = ultimoEstado.ganttLength;
  eventosGantt.length = ultimoEstado.eventosLength;

  // Remove tarefas criadas dinamicamente após o snapshot e restaura os campos das demais
  const idsSalvos = new Set(ultimoEstado.tarefas.map(t => t.id));
  configSistema.tarefas = configSistema.tarefas.filter(t => idsSalvos.has(t.id));

  ultimoEstado.tarefas.forEach(tSalva => {
    const tAtual = configSistema.tarefas.find(t => t.id === tSalva.id);
    if (tAtual) {
      Object.assign(tAtual, tSalva);
    }
  });

  const testeRestaurado = executarTesteEscalonabilidade(
    configSistema.tarefas,
    configSistema.algoritmo,
    configSistema.qtdCpus,
    configSistema.tickAtual
  );
  atualizarPainelEscalonabilidade(testeRestaurado);

  log(`<<< Retrocedido para o TICK ${configSistema.tickAtual}`);
  if (historicoEstados.length === 0) document.getElementById('btnBack').disabled = true;

  atualizarCamposGlobaisGUI();
  atualizarDropdownTarefas();
  atualizarMetricasCPUs();
  desenharGantt();
}

// Verifica se a simulação está bloqueada por tarefas ou servidores pendentes suspensos manualmente
function sistemaSemProgressoPossivel() {
  const tarefasReais = configSistema.tarefas.filter(t => t.tipoTarefa !== "SERVIDOR");
  const pendentes = tarefasReais.filter(t => !tarefaEstaConcluida(t));

  if (pendentes.length === 0) return false;

  // Todas as tarefas restantes estão suspensas
  if (!pendentes.some(t => t.estado !== "SUSPENSA")) return true;

  // Restam apenas aperiódicas/esporádicas, mas nenhum servidor está ativo
  const existePeriodicaAtiva = pendentes.some(t => t.tipoTarefa === "PERIODICA" && t.estado !== "SUSPENSA");
  if (!existePeriodicaAtiva) {
    const existeServidorAtivo = configSistema.tarefas.some(
      t => t.tipoTarefa === "SERVIDOR" && t.estado !== "SUSPENSA"
    );
    if (!existeServidorAtivo) return true;
  }

  return false;
}

// Executa a simulação continuamente até concluir todas as tarefas, detectar bloqueio ou atingir o limite de segurança
function executarTudo() {
  const maiorPeriodo = configSistema.tarefas.reduce((max, t) => Math.max(max, Math.abs(t.periodo) || 10), 10);
  const maxEventoEsp = configSistema.tarefas.reduce((max, t) => {
    const ultimo = t.instantesChegadaAbsolutos.length > 0 ? t.instantesChegadaAbsolutos[t.instantesChegadaAbsolutos.length - 1] : 0;
    return Math.max(max, ultimo + t.prazo);
  }, 0);
  const limiteSeguranca = Math.max(10000, maiorPeriodo * 25, maxEventoEsp + 500);
  let passos = 0;
  let interrompidoPorBloqueio = false;

  // Acumula logs em lote durante o loop para evitar atualizações custosas no DOM a cada tick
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

// Verifica se todas as tarefas reais (excluindo servidores) já finalizaram suas execuções
function todasTarefasConcluidas() {
  const tarefasReais = configSistema.tarefas.filter(t => t.tipoTarefa !== "SERVIDOR");
  if (tarefasReais.length === 0) return true;
  return tarefasReais.every(t => tarefaEstaConcluida(t));
}

// Calcula e renderiza os cartões de métricas de tempo ativo e ocioso para cada CPU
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

// Preenche um retângulo no canvas com padrão hachurado diagonal para diferenciar visualmente os servidores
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

// Traça o caminho de um retângulo com cantos arredondados no contexto 2D do canvas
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

// Renderiza o diagrama de Gantt completo (eixos, tarefas, servidores, CPUs, eventos e legenda) no canvas
function desenharGantt() {
  const canvas = document.getElementById('ganttCanvas');
  const ctx = canvas.getContext('2d');
  const tarefas = configSistema.tarefas;

  if (tarefas.length === 0) return;

  // Define a janela de ticks visível respeitando o limite máximo de largura do canvas
  const maxEventoVisivel = eventosGantt.reduce((max, ev) => {
    if (ev.tipo === "DEADLINE" && ev.tick <= configSistema.tickAtual + 15) {
      return Math.max(max, ev.tick);
    }
    return ev.tick <= configSistema.tickAtual + 1 ? Math.max(max, ev.tick) : max;
  }, 0);

  const totalTicks = Math.max(configSistema.tickAtual + 2, maxEventoVisivel + 1, 20);
  const MAX_CANVAS_WIDTH = 16000;
  const cellHeight = 42;
  const marginLeft = 120;
  const marginTop = 45;
  const espacoEntreSecoes = 52;
  const numCpus = configSistema.qtdCpus;
  const larguraDisponivel = MAX_CANVAS_WIDTH - marginLeft - 30;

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
  const yBaseTarefas = marginTop + alturaTarefas;
  const yInicioCPUs = yBaseTarefas + espacoEntreSecoes;
  const alturaCPUs = numCpus * cellHeight;
  const marginBottom = 95;

  canvas.width = marginLeft + ticksExibidos * cellWidth + 30;
  canvas.height = yInicioCPUs + alturaCPUs + marginBottom;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (tickInicio > 0) {
    ctx.fillStyle = "#b45309";
    ctx.font = "bold 11px Arial";
    ctx.textAlign = "left";
    ctx.fillText(`Janela: ticks ${tickInicio}–${tickFim} (limite de largura)`, 10, 18);
  }

  // Desenha o eixo X superior, as linhas verticais da grade e a régua inferior das tarefas
  ctx.font = "12px Arial";
  ctx.textAlign = "center";
  for (let i = 0; i <= ticksExibidos; i++) {
    const t = tickInicio + i;
    const x = marginLeft + i * cellWidth;

    ctx.fillStyle = "#333333";
    ctx.fillText(t.toString(), x, marginTop - 12);

    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, marginTop);
    ctx.lineTo(x, yBaseTarefas);
    ctx.stroke();

    ctx.strokeStyle = "#333333";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, yBaseTarefas);
    ctx.lineTo(x, yBaseTarefas + 5);
    ctx.stroke();

    ctx.fillStyle = "#111827";
    ctx.fillText(t.toString(), x, yBaseTarefas + 18);

    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, yInicioCPUs);
    ctx.lineTo(x, yInicioCPUs + alturaCPUs);
    ctx.stroke();
  }

  ctx.strokeStyle = "#333333";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(marginLeft, yBaseTarefas);
  ctx.lineTo(marginLeft + ticksExibidos * cellWidth, yBaseTarefas);
  ctx.stroke();

  // Desenha os rótulos e linhas do eixo Y para tarefas e servidores (menor ID junto ao eixo X)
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

  // Desenha os rótulos e linhas do eixo Y para cada CPU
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

  // Renderiza os blocos de execução, suspensão e ociosidade diferenciados por tipo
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

            // Desenha etiqueta interna sobre o bloco do servidor indicando CPU e tarefa atendida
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

    // Desenha o bloco correspondente na linha de status das CPUs (ignora registro espelho viaServidor)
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

  // Desenha um símbolo preto com contorno branco para manter legibilidade sobre qualquer cor de fundo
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

  // Renderiza os marcadores de eventos (ingresso, deadline, conclusão, deadline miss e sorteio)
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
      desenharSimboloPreto("♦", x + cellWidth / 2, y + 11, "bold 12px Arial");
    }
  });

  desenharLegendaGantt(ctx, yInicioCPUs + alturaCPUs + 30);
}

// Desenha a legenda dos padrões visuais e símbolos na parte inferior do diagrama de Gantt
function desenharLegendaGantt(ctx, yInicio) {
  ctx.fillStyle = "#000000";
  ctx.font = "bold 12px Arial";
  ctx.textAlign = "left";
  ctx.fillText("Legenda:", 12, yInicio);

  let xCoord = 72;

  ctx.fillStyle = "#d1d5db";
  ctx.fillRect(xCoord, yInicio - 10, 14, 12);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 1;
  ctx.strokeRect(xCoord, yInicio - 10, 14, 12);
  ctx.fillStyle = "#000000";
  ctx.font = "11px Arial";
  ctx.fillText("Periódica", xCoord + 18, yInicio);

  xCoord += 75;
  preencherHachuradoDiagonal(ctx, xCoord, yInicio - 10, 14, 12, "#9ca3af");
  ctx.fillStyle = "#000000";
  ctx.fillText("Servidor", xCoord + 18, yInicio);

  xCoord += 70;
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(xCoord, yInicio - 10, 14, 12);
  ctx.strokeStyle = "#000000";
  ctx.lineWidth = 2.2
  ctx.strokeRect(xCoord, yInicio - 10, 14, 12);
  ctx.fillStyle = "#000000";
  ctx.fillText("Aper/Esp", xCoord + 18, yInicio);

  xCoord += 72;
  ctx.fillStyle = "#000000";
  // Desenha o padrão pontilhado na legenda para tarefas suspensas
  for (let px = xCoord; px < xCoord + 14; px += 4) {
    for (let py = yInicio - 9; py < yInicio + 2; py += 4) {
      ctx.fillRect(px, py, 2, 2);
    }
  }
  ctx.fillText("Suspensa", xCoord + 18, yInicio);

  xCoord += 72;
  ctx.font = "bold 13px Arial";
  ctx.fillText("↑", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Ingresso", xCoord + 11, yInicio);

  xCoord += 60;
  ctx.font = "bold 13px Arial";
  ctx.fillText("↓", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Deadline", xCoord + 11, yInicio);

  xCoord += 62;
  ctx.font = "bold 12px Arial";
  ctx.fillText("★", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Término", xCoord + 13, yInicio);

  xCoord += 62;
  ctx.font = "bold 12px Arial";
  ctx.fillText("✕", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Deadline Miss", xCoord + 13, yInicio);

  xCoord += 90;
  ctx.font = "bold 12px Arial";
  ctx.fillText("♦", xCoord, yInicio);
  ctx.font = "11px Arial";
  ctx.fillText("Sorteio", xCoord + 13, yInicio);
}

// Exporta o conteúdo atual do canvas do gráfico de Gantt como uma imagem PNG
function exportarGanttParaPNG() {
  const canvas = document.getElementById('ganttCanvas');
  if (!canvas || canvas.width === 0 || canvas.height === 0) {
    alert("Não há gráfico renderizado para exportar.");
    return;
  }

  // Converte o canvas em Blob e dispara o download via link temporário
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
    // Libera a URL temporária da memória após iniciar o download
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    log("Gráfico de Gantt exportado em PNG com sucesso!");
  }, "image/png");
}

// Sincroniza os campos globais da interface com a configuração atual do sistema
function atualizarCamposGlobaisGUI() {
  document.getElementById('selectGlobalAlgo').value = configSistema.algoritmo;
  document.getElementById('inputGlobalQuantum').value = configSistema.quantum;
  if (document.getElementById('selectAperiodicPolicy')) {
    document.getElementById('selectAperiodicPolicy').value = configSistema.politicaAperiodica;
  }
}

// Valida e aplica alterações globais de algoritmo, quantum e política de fila aperiódica
function aplicarModificacaoGlobal() {
  const novoAlgo = document.getElementById('selectGlobalAlgo').value;
  const novoQuantum = parseIntEstrito(document.getElementById('inputGlobalQuantum').value);
  const novaPoliticaAp = document.getElementById('selectAperiodicPolicy').value;

  if (isNaN(novoQuantum) || novoQuantum < 0) {
    alert("Erro de Validação: O quantum deve ser um número inteiro >= 0.");
    return;
  }

  // Verifica se o conjunto atual de tarefas permanece escalonável sob o novo algoritmo
  const teste = executarTesteEscalonabilidade(
    configSistema.tarefas,
    novoAlgo,
    configSistema.qtdCpus,
    configSistema.tickAtual
  );
  if (!teste.escalonavel) {
    log(`MODIFICAÇÃO GLOBAL REJEITADA (Req. 3): ${teste.mensagem}`);
    alert(`Alteração rejeitada pelo Teste de Escalonabilidade (Req. 3): ${teste.mensagem}`);
    return;
  }

  // Salva o estado anterior para permitir desfazer antes de aplicar as alterações
  salvarSnapshot();
  atualizarPainelEscalonabilidade(teste);

  configSistema.algoritmo = novoAlgo;
  configSistema.quantum = novoQuantum;
  configSistema.politicaAperiodica = novaPoliticaAp;

  log(`MODIFICAÇÃO GLOBAL: Algoritmo=${novoAlgo}, Quantum=${novoQuantum}, Política Fila Aperiódica=${novaPoliticaAp}.`);
  desenharGantt();
}

// Atualiza a lista suspensa de tarefas editáveis preservando a seleção anterior quando possível
function atualizarDropdownTarefas() {
  const select = document.getElementById('selectTaskEdit');
  const valorAnterior = select.value;
  select.innerHTML = "";

  configSistema.tarefas.forEach(task => {
    const option = document.createElement('option');
    option.value = task.id;
    // Exibe a capacidade atual/máxima no rótulo para servidores com orçamento periódico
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

// Preenche os campos do formulário de edição com os atributos atuais da tarefa selecionada
function carregarCamposEdicao() {
  const taskId = document.getElementById('selectTaskEdit').value;
  const task = configSistema.tarefas.find(t => t.id === taskId);
  if (!task) return;

  // Mapeia o estado EXECUTANDO para PRONTA, pois o select não expõe EXECUTANDO diretamente
  const estadosDisponiveis = ["PRONTA", "SUSPENSA", "ESPERANDO_PERIODO"];
  const estadoParaSelect = task.estado === "EXECUTANDO" ? "PRONTA" : task.estado;
  document.getElementById('selectStateEdit').value = estadosDisponiveis.includes(estadoParaSelect) ? estadoParaSelect : "PRONTA";
  document.getElementById('inputDurationEdit').value = task.tipoTarefa === "SERVIDOR"
    ? Math.max(1, task.capacidadeRestante)
    : Math.max(1, task.tempoRestanteCPU);
  document.getElementById('inputDeadlineEdit').value = task.prazo;

  // Habilita período e lista de eventos apenas para os tipos de tarefa compatíveis
  const inputPeriodo = document.getElementById('inputPeriodEdit');
  if (inputPeriodo) {
    inputPeriodo.value = task.periodo;
    inputPeriodo.disabled = (task.tipoTarefa === "APERIODICA");
  }

  const inputEventos = document.getElementById('inputEventsEdit');
  if (inputEventos) {
    inputEventos.value = task.listaEventos || "";
    inputEventos.disabled = (task.tipoTarefa !== "ESPORADICA");
  }
}

// Valida e aplica edições manuais em uma tarefa existente após testar sua escalonabilidade
function aplicarModificacaoTarefa() {
  const taskId = document.getElementById('selectTaskEdit').value;
  const task = configSistema.tarefas.find(t => t.id === taskId);
  if (!task) return;

  if (tarefaEstaConcluida(task)) {
    alert(`Modificação inválida: A tarefa '${task.id}' já está concluída.`);
    return;
  }

  const novoEstado = document.getElementById('selectStateEdit').value;
  const novaDuracao = parseIntEstrito(document.getElementById('inputDurationEdit').value);
  const novoPrazo = parseIntEstrito(document.getElementById('inputDeadlineEdit').value);

  if (isNaN(novaDuracao) || novaDuracao <= 0 || isNaN(novoPrazo) || novoPrazo <= 0) {
    alert("Erro de Validação: Duração/Capacidade e Prazo devem ser inteiros maiores que zero.");
    return;
  }

  // Valida o sinal do período conforme o tipo da tarefa (> 0 para periódicas/servidores, < 0 para esporádicas)
  const inputPeriodo = document.getElementById('inputPeriodEdit');
  let novoPeriodo = task.periodo;
  if (inputPeriodo && !inputPeriodo.disabled) {
    novoPeriodo = parseIntEstrito(inputPeriodo.value);
    if (task.tipoTarefa === "PERIODICA" || task.tipoTarefa === "SERVIDOR") {
      if (isNaN(novoPeriodo) || novoPeriodo <= 0) {
        alert("Erro de Validação: Período de tarefa periódica/servidor deve ser um inteiro > 0.");
        return;
      }
    } else if (task.tipoTarefa === "ESPORADICA") {
      if (isNaN(novoPeriodo) || novoPeriodo >= 0) {
        alert("Erro de Validação: Período de tarefa esporádica deve ser um inteiro < 0.");
        return;
      }
    }
  }

  const novoPeriodoMinimo = task.tipoTarefa === "ESPORADICA" ? Math.abs(novoPeriodo) : 0;

  // Reinterpreta a lista de eventos esporádicos e recalcula o índice da próxima chegada
  const inputEventos = document.getElementById('inputEventsEdit');
  let novaListaEventos = task.listaEventos;
  let novosInstantesAbsolutos = task.instantesChegadaAbsolutos;
  let novoIndiceProximaChegada = task.indiceProximaChegada;

  if (task.tipoTarefa === "ESPORADICA") {
    if (inputEventos && !inputEventos.disabled) {
      novaListaEventos = inputEventos.value.trim();
    }
    try {
      novosInstantesAbsolutos = parsearEventosEsporadica(novaListaEventos, task.ingresso, novoPeriodoMinimo);
    } catch (err) {
      alert(`Erro de Validação na lista_eventos: ${err.message}`);
      return;
    }

    // Se a tarefa ficar ativa agora, ignora chegadas no tick atual; caso contrário, inclui o tick atual
    const corte = (novoEstado === "PRONTA" || novoEstado === "SUSPENSA")
      ? configSistema.tickAtual
      : configSistema.tickAtual - 1;
    const proxIdx = novosInstantesAbsolutos.findIndex(inst => inst > corte);
    novoIndiceProximaChegada = proxIdx === -1 ? novosInstantesAbsolutos.length : proxIdx;
  }

  // Bloqueia transições para ESPERANDO_PERIODO quando o tipo da tarefa não possui recarga ou próxima chegada
  if (task.tipoTarefa === "APERIODICA" && novoEstado === "ESPERANDO_PERIODO") {
    alert("Transição inválida: Tarefas aperiódicas não possuem período para entrar em ESPERANDO_PERIODO.");
    return;
  }
  if (task.tipoTarefa === "SERVIDOR" && task.tipoServidor === "BS" && novoEstado === "ESPERANDO_PERIODO") {
    alert("Transição inválida: Background Server (BS) não utiliza recarga periódica.");
    return;
  }
  if (task.tipoTarefa === "ESPORADICA" && novoEstado === "ESPERANDO_PERIODO" &&
      novoIndiceProximaChegada >= novosInstantesAbsolutos.length) {
    alert("Transição inválida: Não há próximas ocorrências em lista_eventos para colocar a tarefa esporádica em ESPERANDO_PERIODO.");
    return;
  }

  // Recalcula início do ciclo, deadline e próximo ingresso conforme a transição de estado escolhida
  const estavaInativa = task.estado === "AGUARDANDO_INGRESSO" || task.estado === "ESPERANDO_PERIODO";
  const ativacaoForcada = estavaInativa && novoEstado === "PRONTA";

  let novoInicioCiclo = task.inicioCicloAtual;
  let novoDeadlineAtual = task.deadlineAtual;
  let novoProximoIngresso = task.proximoIngresso;
  let novoDeadlinePerdido = task.deadlinePerdidoRegistrado;

  if (ativacaoForcada) {
    novoInicioCiclo = configSistema.tickAtual;
    novoDeadlineAtual = configSistema.tickAtual + novoPrazo;
    novoDeadlinePerdido = false;
    if (task.tipoTarefa === "PERIODICA") {
      novoProximoIngresso = configSistema.tickAtual;
    } else if (task.tipoTarefa === "SERVIDOR" && task.tipoServidor !== "BS") {
      novoProximoIngresso = configSistema.tickAtual + novoPeriodo;
    }
  } else if (novoEstado === "ESPERANDO_PERIODO") {
    if (task.tipoTarefa === "PERIODICA" || (task.tipoTarefa === "SERVIDOR" && task.tipoServidor !== "BS")) {
      novoProximoIngresso = Math.max(configSistema.tickAtual + 1, task.inicioCicloAtual + novoPeriodo);
    }
  } else if (novoEstado === "PRONTA" || novoEstado === "SUSPENSA") {
    if (task.estado !== "AGUARDANDO_INGRESSO") {
      novoDeadlineAtual = task.inicioCicloAtual + novoPrazo;
      if (task.tipoTarefa === "SERVIDOR" && task.tipoServidor !== "BS") {
        novoProximoIngresso = task.inicioCicloAtual + novoPeriodo;
      }
    }
  }

  // Verifica se o tempo restante cabe na janela até o deadline antes do teste global
  if (task.tipoTarefa !== "SERVIDOR" && novoEstado === "PRONTA") {
    const janelaRestante = novoDeadlineAtual - configSistema.tickAtual;
    if (novaDuracao > janelaRestante) {
      const msg = `NÃO ESCALONÁVEL (Edição Manual): '${task.id}' exigiria ${novaDuracao} tick(s), excedendo a janela restante até o novo deadline (${janelaRestante} tick(s)).`;
      log(`EDIÇÃO REJEITADA (Req. 3): ${msg}`);
      alert(msg);
      return;
    }
  }

  const novaCapacidadeMaxima = task.tipoTarefa === "SERVIDOR"
    ? Math.max(task.capacidadeMaxima, novaDuracao)
    : task.capacidadeMaxima;

  // Monta uma cópia do conjunto de tarefas para testar escalonabilidade sem alterar a TCB original
  const conjuntoCandidato = configSistema.tarefas.map(t => {
    if (t.id !== task.id) return t;
    return {
      ...t,
      estado: novoEstado,
      periodo: novoPeriodo,
      periodoMinimo: novoPeriodoMinimo,
      prazo: novoPrazo,
      listaEventos: novaListaEventos,
      instantesChegadaAbsolutos: novosInstantesAbsolutos,
      indiceProximaChegada: novoIndiceProximaChegada,
      inicioCicloAtual: novoInicioCiclo,
      proximoIngresso: novoProximoIngresso,
      deadlineAtual: novoDeadlineAtual,
      capacidadeMaxima: novaCapacidadeMaxima,
      capacidadeRestante: t.tipoTarefa === "SERVIDOR" ? novaDuracao : t.capacidadeRestante,
      tempoRestanteCPU: t.tipoTarefa === "SERVIDOR" ? t.tempoRestanteCPU : novaDuracao
    };
  });

  const teste = executarTesteEscalonabilidade(
    conjuntoCandidato,
    configSistema.algoritmo,
    configSistema.qtdCpus,
    configSistema.tickAtual
  );

  if (!teste.escalonavel) {
    log(`EDIÇÃO REJEITADA (Req. 3): Modificação em '${task.id}' reprovada — ${teste.mensagem}`);
    alert(`Alteração rejeitada pelo Teste de Escalonabilidade (Req. 3): ${teste.mensagem}`);
    return;
  }

  salvarSnapshot();
  atualizarPainelEscalonabilidade(teste);

  task.estado = novoEstado;
  task.periodo = novoPeriodo;
  task.periodoMinimo = novoPeriodoMinimo;
  task.prazo = novoPrazo;
  task.listaEventos = novaListaEventos;
  task.instantesChegadaAbsolutos = novosInstantesAbsolutos;
  task.indiceProximaChegada = novoIndiceProximaChegada;
  task.inicioCicloAtual = novoInicioCiclo;
  task.proximoIngresso = novoProximoIngresso;
  task.deadlineAtual = novoDeadlineAtual;
  task.deadlinePerdidoRegistrado = novoDeadlinePerdido;

  if (task.tipoTarefa === "SERVIDOR") {
    task.capacidadeMaxima = novaCapacidadeMaxima;
    task.capacidadeRestante = novaDuracao;
  } else {
    task.tempoRestanteCPU = novaDuracao;
  }

  // Registra marcadores de ingresso e deadline no Gantt quando a tarefa é ativada manualmente
  if (ativacaoForcada) {
    eventosGantt.push({ tick: configSistema.tickAtual, taskId: task.id, tipo: "INGRESSO" });
    if (task.tipoServidor !== "BS") {
      eventosGantt.push({ tick: task.deadlineAtual, taskId: task.id, tipo: "DEADLINE" });
    }
  }

  log(`MODIFICAÇÃO MANUAL em '${task.id}': Estado=${task.estado}, Restante/Cap=${novaDuracao}, Período=${task.periodo}, Prazo=${task.prazo}, DeadlineAtual=${task.deadlineAtual}.`);
  atualizarDropdownTarefas();
  desenharGantt();
}

// Cria e admite uma nova tarefa durante a simulação após validar os campos e o teste de escalonabilidade/admissão
function criarNovaTarefaDinamica() {
  try {
    const id = String(document.getElementById('newTaskId').value).trim();
    const cor = document.getElementById('newTaskColor').value.trim();
    const duracao = parseIntEstrito(document.getElementById('newTaskDuration').value);
    const periodo = parseIntEstrito(document.getElementById('newTaskPeriod').value);
    const prazo = parseIntEstrito(document.getElementById('newTaskDeadline').value);
    const eventos = document.getElementById('newTaskEvents').value.trim();
    const ingressoAtual = configSistema.tickAtual;

    if (!id) throw new Error("Informe um ID válido para a nova tarefa.");
    if (configSistema.tarefas.some(t => String(t.id).toLowerCase() === id.toLowerCase())) {
      throw new Error(`Já existe uma tarefa com o ID '${id}'.`);
    }
    if (!/^#?[0-9A-Fa-f]{6}$/.test(cor)) {
      throw new Error("Cor RGB hexadecimal inválida (use 6 dígitos hex, ex.: 8E44AD).");
    }
    if (isNaN(duracao) || duracao <= 0 || isNaN(periodo) || isNaN(prazo) || prazo <= 0) {
      throw new Error("Duração e Prazo devem ser inteiros > 0, e Período deve ser um inteiro válido.");
    }
    if (detectarTipoServidor(id) && periodo <= 0) {
      throw new Error("Servidores (BSxx, PSxx, DSxx, SSxx) devem ter período > 0.");
    }

    const novaTarefa = new TCB(id, cor, ingressoAtual, duracao, periodo, prazo, eventos);

    // Periódicas e servidores passam pelo teste global de escalonabilidade antes da admissão
    if (novaTarefa.tipoTarefa === "PERIODICA" || novaTarefa.tipoTarefa === "SERVIDOR") {
      const conjuntoCandidato = [...configSistema.tarefas, novaTarefa];
      const resultadoTeste = executarTesteEscalonabilidade(
        conjuntoCandidato,
        configSistema.algoritmo,
        configSistema.qtdCpus,
        ingressoAtual
      );
      atualizarPainelEscalonabilidade(resultadoTeste);

      if (!resultadoTeste.escalonavel) {
        log(`ADMISSÃO REJEITADA (Req. 3): Nova tarefa '${id}' recusada -> ${resultadoTeste.mensagem}`);
        alert(`Tarefa '${id}' recusada pelo Teste de Escalonabilidade:\n\n${resultadoTeste.mensagem}`);
        return;
      }

      salvarSnapshot();
      novaTarefa.estado = "PRONTA";
      if (novaTarefa.tipoTarefa === "SERVIDOR") {
        novaTarefa.proximoIngresso = ingressoAtual + novaTarefa.periodo;
      }
      eventosGantt.push({ tick: ingressoAtual, taskId: novaTarefa.id, tipo: "INGRESSO" });
      if (novaTarefa.tipoServidor !== "BS") {
        eventosGantt.push({ tick: novaTarefa.deadlineAtual, taskId: novaTarefa.id, tipo: "DEADLINE" });
      }
    } else if (novaTarefa.tipoTarefa === "APERIODICA") {
      // Aperiódicas passam imediatamente pelo teste de admissão dinâmico nos servidores
      const admissao = testarAdmissaoDinamicaServidor(
        {
          id: novaTarefa.id,
          tipoTarefa: novaTarefa.tipoTarefa,
          duracao: novaTarefa.duracao,
          prazo: novaTarefa.prazo,
          deadlineAbsoluto: ingressoAtual + novaTarefa.prazo
        },
        ingressoAtual,
        configSistema.tarefas,
        configSistema.qtdCpus
      );

      if (!admissao.aceita) {
        log(`[t=${ingressoAtual}] ADMISSÃO REJEITADA (Req. 3): Aperiódica '${id}' recusada -> ${admissao.motivo}`);
        alert(`Aperiódica '${id}' recusada pelo Teste de Admissão Dinâmico:\n\n${admissao.motivo}`);
        return;
      }

      salvarSnapshot();
      novaTarefa.estado = "PRONTA";
      novaTarefa.inicioCicloAtual = ingressoAtual;
      novaTarefa.deadlineAtual = ingressoAtual + novaTarefa.prazo;
      eventosGantt.push({ tick: ingressoAtual, taskId: novaTarefa.id, tipo: "INGRESSO" });
      eventosGantt.push({ tick: novaTarefa.deadlineAtual, taskId: novaTarefa.id, tipo: "DEADLINE" });
    } else if (novaTarefa.tipoTarefa === "ESPORADICA") {
      // Esporádicas validam o conjunto global e, se houver chegada imediata, testam a admissão no servidor
      const resultadoTeste = executarTesteEscalonabilidade(
        [...configSistema.tarefas, novaTarefa],
        configSistema.algoritmo,
        configSistema.qtdCpus,
        ingressoAtual
      );
      if (!resultadoTeste.escalonavel) {
        log(`ADMISSÃO REJEITADA (Req. 3): Esporádica '${id}' recusada -> ${resultadoTeste.mensagem}`);
        alert(`Esporádica '${id}' recusada pelo Teste de Escalonabilidade:\n\n${resultadoTeste.mensagem}`);
        return;
      }

      if (novaTarefa.instantesChegadaAbsolutos.length > 0 &&
          novaTarefa.instantesChegadaAbsolutos[0] <= ingressoAtual) {
        const dAbs = novaTarefa.instantesChegadaAbsolutos[0] + novaTarefa.prazo;
        const admissao = testarAdmissaoDinamicaServidor(
          {
            id: novaTarefa.id,
            tipoTarefa: novaTarefa.tipoTarefa,
            duracao: novaTarefa.duracao,
            prazo: novaTarefa.prazo,
            deadlineAbsoluto: dAbs
          },
          ingressoAtual,
          configSistema.tarefas,
          configSistema.qtdCpus
        );
        if (!admissao.aceita) {
          log(`[t=${ingressoAtual}] ADMISSÃO REJEITADA (Req. 3): Esporádica '${id}' recusada -> ${admissao.motivo}`);
          alert(`Esporádica '${id}' recusada pelo Teste de Admissão Dinâmico:\n\n${admissao.motivo}`);
          return;
        }
      }

      salvarSnapshot();
      atualizarPainelEscalonabilidade(resultadoTeste);
      novaTarefa.estado = "AGUARDANDO_INGRESSO";
    }

    // Insere a tarefa e mantém a ordenação decrescente de IDs usada na renderização do Gantt
    configSistema.tarefas.push(novaTarefa);
    configSistema.tarefas.sort((a, b) => compararIds(b.id, a.id));

    const painelAtualizado = executarTesteEscalonabilidade(
      configSistema.tarefas,
      configSistema.algoritmo,
      configSistema.qtdCpus,
      ingressoAtual
    );
    atualizarPainelEscalonabilidade(painelAtualizado);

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

// Despeja todas as mensagens acumuladas em modo batch no console de logs de uma só vez
function descarregarBufferLog() {
  modoBatchLog = false;
  if (bufferBatchLog.length === 0) return;

  const logBox = document.getElementById('logOutput');
  // Usa DocumentFragment para minimizar reflows ao inserir múltiplas linhas no DOM
  const fragment = document.createDocumentFragment();

  bufferBatchLog.forEach(msg => {
    const linha = document.createElement('div');
    linha.textContent = `> ${msg}`;
    fragment.appendChild(linha);
  });

  logBox.appendChild(fragment);
  // Remove as linhas mais antigas caso o limite máximo do console seja ultrapassado
  while (logBox.childElementCount > MAX_LOG_LINES) {
    logBox.removeChild(logBox.firstElementChild);
  }
  logBox.scrollTop = logBox.scrollHeight;
  bufferBatchLog = [];
}

// Registra uma mensagem no console de logs da interface ou no buffer quando o modo batch está ativo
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