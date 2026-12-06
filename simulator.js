// ============================================================================
// PARTE 1: ESTRUTURA DE DADOS (TCB), CLASSIFICAÇÃO DE TIPOS E ESCALONADORES
// ============================================================================

// Identifica se o ID segue o padrão de servidor do Projeto B (Req. 2):
// BSxx (Background), PSxx (Polling), DSxx (Deferrable), SSxx (Sporadic)
function detectarTipoServidor(id) {
  const match = String(id).trim().match(/^(BS|PS|DS|SS)\d+$/i);
  return match ? match[1].toUpperCase() : null;
}

// Validação estrita de inteiros (rejeita "10abc", "3.5", espaços vazios, etc.)
function parseIntEstrito(valor) {
  const str = String(valor ?? "").trim();
  if (!/^-?\d+$/.test(str)) return NaN;
  return parseInt(str, 10);
}

// Interpreta e valida a lista de ocorrências de uma tarefa esporádica (Req. 1.3 - Projeto B)
function parsearEventosEsporadica(listaEventosStr, ingressoBase, periodoMinimo) {
  if (!listaEventosStr || listaEventosStr.trim().length === 0) {
    throw new Error("Tarefa esporádica (período < 0) deve informar os instantes em 'lista_eventos' (ex.: 0, 10, 22).");
  }

  const partes = listaEventosStr.split(',').map(s => s.trim()).filter(s => s.length > 0);
  if (partes.length === 0) {
    throw new Error("Lista de eventos da tarefa esporádica está vazia.");
  }

  const valores = partes.map(p => {
    const val = parseIntEstrito(p);
    if (isNaN(val) || val < 0) {
      throw new Error(`Instante inválido ('${p}') na lista_eventos. Deve ser inteiro >= 0.`);
    }
    return val;
  });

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

  // Se ingressoBase > 0 e a primeira ocorrência já é >= ingressoBase, os instantes já são absolutos
  // (evita somar ingressoBase duas vezes, como em esp02: ingresso=7 e lista="7,10,13,...")
  const jaSaoAbsolutos = ingressoBase > 0 && valores[0] >= ingressoBase;
  return jaSaoAbsolutos ? valores : valores.map(rel => ingressoBase + rel);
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
    this.ssAtivo = false;            // Indica se o SSxx está ativo atendendo/aguardando fila aperiódica

    // Estado inicial da tarefa/servidor
    if (this.tipoTarefa === "ESPORADICA") {
      this.estado = "AGUARDANDO_INGRESSO";
    } else {
      this.estado = (this.ingresso === 0) ? "PRONTA" : "AGUARDANDO_INGRESSO";
    }

    this.tempoRestanteCPU = this.duracao;
    this.inicioCicloAtual = this.ingresso;
    // Corrige recarga indevida de servidores PS/DS no Tick 1 quando ingresso === 0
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

// Verifica se uma tarefa já concluiu todas as suas execuções (não consome mais banda)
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

// Ordenação natural para IDs em string (ex.: "2" < "10" e "T2" < "T10"), case-insensitive (Req. 2.5 e 3.3.2)
function compararIds(idA, idB) {
  return String(idA).localeCompare(String(idB), undefined, {
    numeric: true,
    sensitivity: 'base'
  });
}

// Escalonadores principais (RM e EDF) com comparação e teste de escalonabilidade encapsulados (Req. 4.2)
const Escalonadores = {
  RM: {
    nome: "Rate Monotonic",
    comparar: (a, b) => a.periodo - b.periodo,
    testarEscalonabilidade({ escalonaveis, qtdCpus, uTotalSistema, prazoMenorQuePeriodo, detalhes }) {
      const nTarefasEscalona = escalonaveis.length;

      if (qtdCpus === 1) {
        const limiteLL = nTarefasEscalona * (Math.pow(2, 1 / nTarefasEscalona) - 1);
        if (!prazoMenorQuePeriodo && uTotalSistema <= limiteLL + 1e-9) {
          return {
            escalonavel: true,
            nivel: "ok",
            mensagem: `ESCALONÁVEL (RM - Liu & Layland): U_total = ${(uTotalSistema * 100).toFixed(1)}% <= Limite ${(limiteLL * 100).toFixed(1)}% (1 CPU).`,
            detalhes
          };
        }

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
    comparar: (a, b) => a.deadlineAtual - b.deadlineAtual,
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

      // Multiprocessador Global EDF (m > 1)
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
// ANTES de qualquer tarefa ou modificação ser aceita na simulação (Requisito 3).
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

  // 1. Utilização e densidade das tarefas periódicas ativas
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

  // 2. Utilização e largura de banda dos servidores ativos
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

  // 3. Carga das tarefas esporádicas e aperiódicas ativas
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

  // Verificação 1: Existência de servidor se houver tarefas aperiódicas ou esporádicas ativas (Req. 1.1)
  if ((aperiodicas.length > 0 || esporadicas.length > 0) && totalServidores === 0) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: "NÃO ESCALONÁVEL: Existem tarefas aperiódicas/esporádicas ativas, mas nenhum servidor (BS/PS/DS/SS) foi configurado para atendê-las (Req. 1.1).",
      detalhes
    };
  }

  // Verificação 2: Viabilidade individual (nenhuma tarefa/servidor pode exigir > 100% de 1 CPU)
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

  // Verificação 3: Condição necessária de capacidade total nas CPUs (U_total <= qtdCpus)
  if (uTotalSistema > qtdCpus + 1e-9) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: `NÃO ESCALONÁVEL (Sobrecarga): Utilização total U = ${(uTotalSistema * 100).toFixed(1)}% excede a capacidade de ${qtdCpus} CPU(s) (${qtdCpus * 100}%).`,
      detalhes
    };
  }

  // Cálculo da banda efetiva disponível nos servidores (incluindo folga ociosa se houver Background Server)
  const folgaOciosa = Math.max(0, qtdCpus - uTotalSistema);
  const bandaBgDisponivel = servidoresBg.length > 0 ? Math.min(servidoresBg.length, folgaOciosa) : 0;
  const bandaTotalServidores = Math.min(qtdCpus, uServidoresFgBanda + bandaBgDisponivel);

  // Verificação 4 (Aviso informativo): pior caso teórico das esporádicas vs banda dos servidores.
  // Não bloqueia o carregamento — cada ocorrência passa pelo teste de admissão dinâmico na chegada.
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

  // Verificação 5: Para aperiódicas já admitidas na fila, verifica disponibilidade de banda
  if (aperiodicasAdmitidas.length > 0 && bandaTotalServidores <= 1e-9) {
    return {
      escalonavel: false,
      nivel: "fail",
      mensagem: "NÃO ESCALONÁVEL: Não há banda de servidor nem folga ociosa disponível para atender às tarefas aperiódicas.",
      detalhes
    };
  }

  // Se não há tarefas periódicas nem servidores foreground ativos, sistema já foi validado acima
  if (nTarefasEscalona === 0) {
    return {
      escalonavel: true,
      nivel: temAviso ? "warn" : "ok",
      mensagem: `ESCALONÁVEL (${algoritmo}): Nenhuma tarefa periódica/servidor foreground ativo pendente (${qtdCpus} CPU(s)).`,
      detalhes
    };
  }

  // Verificação 6: Critério específico delegado ao escalonador registrado (Req. 4.2)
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

function atualizarPainelEscalonabilidade(resultado) {
  const box = document.getElementById('schedulabilityOutput');
  if (!box) return;
  box.className = "sched-box" + (resultado.nivel === "fail" ? " fail" : resultado.nivel === "warn" ? " warn" : "");
  box.innerHTML = `<strong>${resultado.mensagem}</strong><br><small>${resultado.detalhes.join(" &nbsp;|&nbsp; ")}</small>`;
}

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

  // Regra física básica + item 2.2 (1 servidor atende a tarefa por vez)
  if (dRel <= 0 || computacao > dRel) {
    return {
      aceita: false,
      motivo: `C (${computacao}) > D disponível (${dRel})`
    };
  }

  // Calcula utilização da base (periódicas + servidores foreground) para estimar folga do BS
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

  // 1. Demanda já comprometida na fila dos servidores com deadline <= dAbs + nova instância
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

  // 2. Capacidade efetiva dos servidores na janela [tempoAtual, dAbs)
  let capacidadeDisponivel = 0;
  for (const srv of servidoresAtivos) {
    // Se o servidor ainda não ingressou antes do deadline, não pode ajudar esta instância
    if (srv.ingresso >= dAbs) continue;

    const janelaSrv = dAbs - Math.max(tempoAtual, srv.ingresso);
    if (janelaSrv <= 0) continue;

    if (srv.tipoServidor === "BS") {
      capacidadeDisponivel += Math.min(janelaSrv, folgaOciosa * janelaSrv);
    } else if (srv.tipoServidor === "PS" || srv.tipoServidor === "DS") {
      let capSrv = 0;
      let proxRecarga;

      if (tempoAtual < srv.ingresso) {
        // Primeira ativação ocorrerá exatamente no offset (srv.ingresso)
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

        srv.ssReposicoesPendentes.forEach(r => {
          if (r.tickReposicao < dAbs) {
            capSrv += Math.min(r.quantidade, dAbs - r.tickReposicao);
          }
        });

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

  // Limite físico de execução simultânea das CPUs no intervalo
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
    } else if (t.tipoTarefa === "SERVIDOR" && t.ingresso === 0) {
      eventosGantt.push({ tick: 0, taskId: t.id, tipo: "INGRESSO" });
      if (t.tipoServidor !== "BS") {
        eventosGantt.push({ tick: t.deadlineAtual, taskId: t.id, tipo: "DEADLINE" });
      }
    }
    // Aperiódicas e esporádicas entram via teste de admissão dinâmico em avancarTick (inclusive quando ingresso === 0)
  });
}

function atualizarNomeArquivoExibido(nome) {
  const el = document.getElementById('fileNameDisplay');
  if (el) el.textContent = nome;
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

  // Admissão incremental da base (periódicas e servidores) na ordem do arquivo, sem abortar o arquivo.
  // Aperiódicas e esporádicas entram apenas como eventos agendados para validação na chegada (Req. 3).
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
      // Garante que não entre na fila de prontas em t=0 antes de passar pelo teste de admissão dinâmico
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
        const taskAnterior = configSistema.tarefas.find(t => String(t.id) === String(h.taskId));
        if (taskAnterior && (taskAnterior.estado === "PRONTA" || taskAnterior.estado === "EXECUTANDO")) {
          tarefasExecutandoAnterior[h.cpu] = taskAnterior;
        }
      }
    }
  }

  // 2A. Primeiro atualiza TAREFAS PERIÓDICAS e SERVIDORES (para que recargas no tick atual
  //     já estejam disponíveis ao testar admissão de aperiódicas/esporádicas que chegam no mesmo tick)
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

    // --- D) SERVIDORES (BSxx, PSxx, DSxx, SSxx - Req. 2 e 2.1) ---
    if (t.tipoTarefa === "SERVIDOR" && t.estado !== "SUSPENSA") {
      if (t.tipoServidor === "BS") {
        if (t.estado === "AGUARDANDO_INGRESSO" && tick >= t.ingresso) {
          t.estado = "PRONTA";
          eventosGantt.push({ tick: tick, taskId: t.id, tipo: "INGRESSO" });
        }
      } else if (t.tipoServidor === "PS" || t.tipoServidor === "DS") {
        // Respeita rigorosamente o offset (ingresso): recarrega em ingresso, ingresso+T, ingresso+2T...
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
            if (t.estado === "ESPERANDO_PERIODO") {
              t.estado = "PRONTA";
            }
            log(`Sporadic Server ${t.id} REPÔS +${somaReposta} de capacidade (Disponível: ${t.capacidadeRestante}/${t.capacidadeMaxima}).`);
          }
        }
      }
    }
  });

  // 2B. Chegada de TAREFAS APERIÓDICAS e ESPORÁDICAS com Teste de Admissão Dinâmico (Req. 3)
  configSistema.tarefas.forEach(t => {
    // --- B) TAREFAS APERIÓDICAS (período === 0 - Req. 1.2) ---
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

    // --- C) TAREFAS ESPORÁDICAS (período < 0 - Req. 1.3) ---
    // Dispara exclusivamente pela lista instantesChegadaAbsolutos (sem duplicar com ingresso/offset)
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

  // 2C. Verificação de DEADLINE MISS e registro de tarefas suspensas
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

  // Regra do Dynamic Sporadic Server (SSxx): ao sair de ocioso com capacidade cheia (ou deadline expirado),
  // atualiza o deadline para tick + prazo antes da disputa de prioridades sob EDF.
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

  // Regra específica do Polling Server (PSxx): somente após seu offset (ingresso),
  // se a fila aperiódica está vazia, o PS descarta sua capacidade restante até o próximo período.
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

  // 5. Monta a Fila de Candidatos à CPU (Periódicas prontas + Servidores elegíveis com trabalho pendente)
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

  // 6. Aloca tarefas/servidores nas CPUs disponíveis (Req. 1.2 e 2.2)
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
      // Req. 2.2: Servidor retira uma tarefa da fila global aperiódica/esporádica, tornando-a inacessível aos demais servidores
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
            escolhida.ssAtivo = false;
          }
          escolhida.estado = "ESPERANDO_PERIODO";
          escolhida.ticksExecutadosContinuos = 0;
        }
      }
    }
  }

  // 6.1 Tarefas periódicas e servidores que não executaram neste tick voltam para PRONTA e zeram o contador de quantum
  configSistema.tarefas.forEach(t => {
    if ((t.tipoTarefa === "PERIODICA" || t.tipoTarefa === "SERVIDOR") && !tarefasExecutadasNesteTick.has(String(t.id))) {
      if (t.estado === "EXECUTANDO") {
        t.estado = "PRONTA";
      }
      t.ticksExecutadosContinuos = 0;
      t.sofreuPreempcaoQuantum = false;
    }
  });

  // 6.2 Polling Server (PSxx) com múltiplos servidores: se outro servidor esvaziou a fila no passo 6,
  // qualquer PS já ativo que não executou descarta sua capacidade restante imediatamente.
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

  // 7. Para Sporadic Servers (SS) que estavam em rajada ativa e pararam neste tick, agenda reposição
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

function sistemaSemProgressoPossivel() {
  const tarefasReais = configSistema.tarefas.filter(t => t.tipoTarefa !== "SERVIDOR");
  const pendentes = tarefasReais.filter(t => !tarefaEstaConcluida(t));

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
  return tarefasReais.every(t => tarefaEstaConcluida(t));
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

  // 1. Eixo X superior, grade vertical e régua replicada na base das tarefas (Req. 2.5)
  ctx.font = "12px Arial";
  ctx.textAlign = "center";
  for (let i = 0; i <= ticksExibidos; i++) {
    const t = tickInicio + i;
    const x = marginLeft + i * cellWidth;

    // Rótulo superior
    ctx.fillStyle = "#333333";
    ctx.fillText(t.toString(), x, marginTop - 12);

    // Grade vertical na área de tarefas
    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, marginTop);
    ctx.lineTo(x, yBaseTarefas);
    ctx.stroke();

    // Marca de tick e rótulo na base da área de tarefas (logo abaixo do menor ID)
    ctx.strokeStyle = "#333333";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, yBaseTarefas);
    ctx.lineTo(x, yBaseTarefas + 5);
    ctx.stroke();

    ctx.fillStyle = "#111827";
    ctx.fillText(t.toString(), x, yBaseTarefas + 18);

    // Grade vertical na área das CPUs
    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, yInicioCPUs);
    ctx.lineTo(x, yInicioCPUs + alturaCPUs);
    ctx.stroke();
  }

  // Linha destacada do eixo X na base das tarefas
  ctx.strokeStyle = "#333333";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(marginLeft, yBaseTarefas);
  ctx.lineTo(marginLeft + ticksExibidos * cellWidth, yBaseTarefas);
  ctx.stroke();

  // 2. Eixo Y - Tarefas e Servidores (menor ID na linha inferior, junto ao eixo X)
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

  // 4. Desenho dos blocos diferenciados por tipo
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

  // 5. Desenho dos eventos nos instantes exatos (com símbolo padrão ♦ para sorteio)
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

// Legenda completa em preto com padrões visuais do Projeto B (Req. 4)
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
  ctx.lineWidth = 2.2;
  ctx.strokeRect(xCoord, yInicio - 10, 14, 12);
  ctx.fillStyle = "#000000";
  ctx.fillText("Aper/Esp", xCoord + 18, yInicio);

  xCoord += 72;
  ctx.fillStyle = "#000000";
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
  const novoQuantum = parseIntEstrito(document.getElementById('inputGlobalQuantum').value);
  const novaPoliticaAp = document.getElementById('selectAperiodicPolicy').value;

  if (isNaN(novoQuantum) || novoQuantum < 0) {
    alert("Erro de Validação: O quantum deve ser um número inteiro >= 0.");
    return;
  }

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

  salvarSnapshot();
  atualizarPainelEscalonabilidade(teste);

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

  // Validação de período (quando editável)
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

  // Validação de lista_eventos (para esporádicas)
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

    const corte = (novoEstado === "PRONTA" || novoEstado === "SUSPENSA")
      ? configSistema.tickAtual
      : configSistema.tickAtual - 1;
    const proxIdx = novosInstantesAbsolutos.findIndex(inst => inst > corte);
    novoIndiceProximaChegada = proxIdx === -1 ? novosInstantesAbsolutos.length : proxIdx;
  }

  // Validação de transições de estado inválidas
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

  // Ajuste seguro de ciclo, deadline e próximo ingresso conforme a transição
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

  // Valida viabilidade imediata da instância atual antes de aplicar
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

  // Monta conjunto candidato sem mutar a TCB original antes do teste de admissão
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

// Requisito 3 (Projeto B): Criação dinâmica de tarefas durante a simulação com Teste de Escalonabilidade pré-admissão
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

    // 1. Periódicas e Servidores: testa escalonabilidade global (RM/EDF) antes de incluir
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
      // 2. Aperiódica criada manualmente: executa o teste de admissão dinâmico imediatamente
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
      // 3. Esporádica criada manualmente: valida existência de servidor e, se houver chegada agora, testa admissão dinâmica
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