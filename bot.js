const { Telegraf } = require('telegraf');

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.6-flash';
const DISCORD_CONTENT_LIMIT = 1800;
const DISCORD_MESSAGE_PREFIX = '📌 Épicos — ';
const SLACK_CONTENT_LIMIT = 2700;
const SLACK_MESSAGE_PREFIX = 'Épicos | Registro Telegram';

function dataAtualBrasilia() {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(new Date());
}

function extrairArgumento(ctx) {
  const texto = ctx.message?.text || '';
  return texto.replace(/^\/[^\s]+(?:@\S+)?\s*/, '').trim();
}

function dividirTexto(texto, limite = DISCORD_CONTENT_LIMIT) {
  let restante = String(texto || '').trim();
  const partes = [];

  while (restante.length > limite) {
    let corte = restante.lastIndexOf('\n', limite);
    if (corte < limite * 0.5) corte = restante.lastIndexOf(' ', limite);
    if (corte <= 0) corte = limite;

    partes.push(restante.slice(0, corte).trimEnd());
    restante = restante.slice(corte).trimStart();
  }

  if (restante) partes.push(restante);
  return partes;
}

function dividirTextoSlack(texto, limite = SLACK_CONTENT_LIMIT) {
  let restante = Array.from(String(texto || ''));
  const partes = [];

  while (restante.length > limite) {
    const janela = restante.slice(0, limite).join('');
    const posicaoEmCaracteres = (separador) => {
      const posicaoUtf16 = janela.lastIndexOf(separador);
      return posicaoUtf16 < 0 ? -1 : Array.from(janela.slice(0, posicaoUtf16 + 1)).length;
    };

    let corte = posicaoEmCaracteres('\n');
    if (corte < limite * 0.55) corte = posicaoEmCaracteres(' ');
    if (corte < limite * 0.55) corte = limite;

    partes.push(restante.slice(0, corte).join(''));
    restante = restante.slice(corte);
  }

  if (restante.length) partes.push(restante.join(''));
  return partes;
}

function sanitizarParaSlack(valor) {
  return String(valor ?? '')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[TOKEN TELEGRAM REDIGIDO]')
    .replace(/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/gi, '[WEBHOOK SLACK REDIGIDO]')
    .replace(/https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/[A-Za-z0-9/_-]+/gi, '[WEBHOOK DISCORD REDIGIDO]')
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[CHAVE GOOGLE REDIGIDA]')
    .replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[CHAVE API REDIGIDA]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gi, '[TOKEN SLACK REDIGIDO]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/gi, '[TOKEN GITHUB REDIGIDO]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[CHAVE AWS REDIGIDA]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [CREDENCIAL REDIGIDA]')
    .replace(/\b([A-Z][A-Z0-9_]*(?:TOKEN|API_KEY|SECRET|PASSWORD|WEBHOOK_URL))\s*[:=]\s*([^\s,;]+)/gi, '$1=[CREDENCIAL REDIGIDA]');
}

function obterUrlDiscord() {
  const valor = process.env.DISCORD_WEBHOOK_URL;
  if (!valor) return null;

  let url;
  try {
    url = new URL(valor);
  } catch (_erro) {
    throw new Error('DISCORD_WEBHOOK_URL inválida.');
  }

  const hostPermitido = ['discord.com', 'discordapp.com'].includes(url.hostname);
  if (
    url.protocol !== 'https:' ||
    !hostPermitido ||
    !url.pathname.startsWith('/api/webhooks/')
  ) {
    throw new Error('DISCORD_WEBHOOK_URL precisa ser um webhook HTTPS do Discord.');
  }

  return url.toString();
}

function obterUrlSlack() {
  const valor = process.env.SLACK_WEBHOOK_URL;
  if (!valor) return null;

  let url;
  try {
    url = new URL(valor);
  } catch (_erro) {
    throw new Error('SLACK_WEBHOOK_URL inválida.');
  }

  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'hooks.slack.com' ||
    !url.pathname.startsWith('/services/')
  ) {
    throw new Error('SLACK_WEBHOOK_URL precisa ser um Incoming Webhook HTTPS do Slack.');
  }

  return url.toString();
}

function registrarEventoSlack(ctx, titulo, conteudo) {
  if (!ctx?.state || !Array.isArray(ctx.state.eventosSlack)) return;

  ctx.state.eventosSlack.push({
    horario: new Date().toISOString(),
    titulo: sanitizarParaSlack(titulo),
    conteudo: sanitizarParaSlack(conteudo),
  });
}

function formatarErro(erro) {
  const nome = erro?.name || 'Erro';
  const mensagem = erro?.message || String(erro || 'Falha sem detalhes');
  return sanitizarParaSlack(`${nome}: ${mensagem}`);
}

function registrarFalhaSlack(ctx, operacao, erro) {
  registrarEventoSlack(ctx, `Falha — ${operacao}`, formatarErro(erro));
}

async function enviarEventosAoSlack(eventos) {
  if (!Array.isArray(eventos) || eventos.length === 0) return false;

  let url;
  try {
    url = obterUrlSlack();
  } catch (_erro) {
    console.error('Registro Slack desativado: SLACK_WEBHOOK_URL inválida.');
    return false;
  }
  if (!url) return false;

  const textoCompleto = eventos.map((evento) =>
    `[${evento.horario}] ${evento.titulo}\n${evento.conteudo}`
  ).join('\n\n---\n\n');
  const partes = dividirTextoSlack(textoCompleto);

  for (let indice = 0; indice < partes.length; indice += 1) {
    const marcador = partes.length > 1 ? ` (parte ${indice + 1}/${partes.length})` : '';
    const texto = `${SLACK_MESSAGE_PREFIX}${marcador}\n${partes[indice]}`;

    try {
      const resposta = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: texto, mrkdwn: false, parse: 'none' }),
      });

      if (!resposta.ok) {
        console.error(`Falha ao enviar registro ao Slack (HTTP ${resposta.status}).`);
        return false;
      }
    } catch (erro) {
      console.error(`Falha ao enviar registro ao Slack: ${formatarErro(erro)}`);
      return false;
    }

    if (indice < partes.length - 1) {
      await new Promise((resolver) => setTimeout(resolver, 1100));
    }
  }

  return true;
}

async function enviarRegistroSlack(titulo, conteudo) {
  return enviarEventosAoSlack([{
    horario: new Date().toISOString(),
    titulo: sanitizarParaSlack(titulo),
    conteudo: sanitizarParaSlack(conteudo),
  }]);
}

function obterTipoMensagem(ctx) {
  const mensagem = ctx.message || ctx.channelPost || ctx.editedMessage || ctx.callbackQuery?.message;
  if (!mensagem) return ctx.updateType || 'atualização Telegram';
  if (mensagem.text) return 'texto';
  if (mensagem.caption) return 'mídia com legenda';
  if (mensagem.photo) return 'foto';
  if (mensagem.document) return 'documento';
  if (mensagem.video) return 'vídeo';
  if (mensagem.animation) return 'animação';
  if (mensagem.audio) return 'áudio';
  if (mensagem.voice) return 'mensagem de voz';
  if (mensagem.video_note) return 'vídeo circular';
  if (mensagem.sticker) return 'figurinha';
  if (mensagem.location) return 'localização';
  if (mensagem.contact) return 'contato';
  if (mensagem.poll) return 'enquete';
  return ctx.updateType || 'mensagem não textual';
}

function descreverMensagemRecebida(ctx) {
  const mensagem = ctx.message || ctx.channelPost || ctx.editedMessage || ctx.callbackQuery?.message;
  const remetente = ctx.from?.username
    ? `@${ctx.from.username}`
    : [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ') || 'remetente sem nome';
  const linhas = [
    `Tipo: ${obterTipoMensagem(ctx)}`,
    `Remetente: ${remetente}`,
    `Atualização: ${ctx.updateType || 'desconhecida'}`,
  ];

  const texto = mensagem?.text || mensagem?.caption || ctx.callbackQuery?.data || ctx.inlineQuery?.query;
  if (texto) linhas.push('', String(texto));

  if (mensagem?.document?.file_name) linhas.push(`Arquivo: ${mensagem.document.file_name}`);
  if (mensagem?.document?.mime_type) linhas.push(`MIME: ${mensagem.document.mime_type}`);
  if (mensagem?.photo || mensagem?.video || mensagem?.animation || mensagem?.audio || mensagem?.voice || mensagem?.sticker) {
    linhas.push('Conteúdo binário: não anexado pelo Incoming Webhook; metadados/legenda registrados.');
  }
  if (mensagem?.location) {
    linhas.push(`Coordenadas: ${mensagem.location.latitude}, ${mensagem.location.longitude}`);
  }

  return linhas.join('\n');
}

function registrarMetricasGemini(ctx, entrada, saida, resposta) {
  const uso = resposta?.usageMetadata || resposta?.usage_metadata || {};
  const metricas = {
    modelo: GEMINI_MODEL,
    chamadas: 1,
    caracteres_entrada: Array.from(String(entrada || '')).length,
    caracteres_saida: Array.from(String(saida || '')).length,
  };

  const campos = {
    tokens_entrada: uso.promptTokenCount ?? uso.prompt_tokens,
    tokens_saida: uso.candidatesTokenCount ?? uso.candidates_tokens,
    tokens_totais: uso.totalTokenCount ?? uso.total_tokens,
  };
  for (const [chave, valor] of Object.entries(campos)) {
    if (Number.isFinite(Number(valor))) metricas[chave] = Number(valor);
  }

  registrarEventoSlack(ctx, 'Métricas de uso Gemini', JSON.stringify(metricas, null, 2));
}

async function enviarAoDiscord(titulo, texto) {
  const url = obterUrlDiscord();
  if (!url) return false;

  const partes = dividirTexto(texto);
  if (!partes.length) return false;

  for (let indice = 0; indice < partes.length; indice += 1) {
    const complemento = partes.length > 1 ? ` (parte ${indice + 1}/${partes.length})` : '';
    const conteudo = `${DISCORD_MESSAGE_PREFIX}${titulo}${complemento}\n\n${partes[indice]}`;

    const resposta = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: conteudo,
        allowed_mentions: { parse: [] },
      }),
    });

    if (!resposta.ok) {
      throw new Error(`Discord respondeu com status ${resposta.status}.`);
    }

    if (indice < partes.length - 1) {
      await new Promise((resolver) => setTimeout(resolver, 700));
    }
  }

  return true;
}

async function gerarComGemini(ctx, ai, texto, instrucaoExtra = '') {
  const systemInstruction = [
    'Você é Game Designer e Programador Sênior, parceiro do usuário na criação e evolução de jogos.',
    'Ajude com conceitos, mecânicas, roteiros, balanceamento, arquitetura, código, testes e planos de implementação.',
    'Responda em português do Brasil, com linguagem direta e prática. Diferencie fatos, suposições e sugestões.',
    'Para jogos web, priorize HTML5 e JavaScript/TypeScript, lógica separada da renderização e soluções leves, salvo pedido diferente.',
    'Ao sugerir mudanças em um projeto existente, preserve os requisitos e funcionalidades que o usuário já aprovou.',
    'Hoje é ' + dataAtualBrasilia() + ' (horário de Brasília).',
    instrucaoExtra,
  ].filter(Boolean).join('\n');

  const resultado = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: texto,
    config: { systemInstruction },
  });

  const textoGerado = (resultado.text || '').trim();
  registrarMetricasGemini(ctx, texto, textoGerado, resultado);
  return textoGerado;
}

async function salvarNoDiscord(ctx, titulo, texto) {
  if (!texto) {
    await ctx.reply('Escreva o conteúdo depois do comando.');
    return;
  }

  try {
    const enviado = await enviarAoDiscord(titulo, texto);
    if (!enviado) {
      await ctx.reply('Configure DISCORD_WEBHOOK_URL na Vercel para habilitar o salvamento no Discord.');
      return;
    }
    await ctx.reply('Salvo no canal do Discord configurado.');
  } catch (erro) {
    registrarFalhaSlack(ctx, 'envio ao Discord', erro);
    console.error('Falha ao enviar conteúdo ao Discord.');
    await ctx.reply('Não consegui enviar ao Discord. Confira a configuração do webhook e tente novamente.');
  }
}

async function gerarEEnviar(ctx, ai, tipo) {
  const pedido = extrairArgumento(ctx);
  if (!pedido) {
    const exemplos = tipo === 'GDD'
      ? 'Exemplo: /gdd jogo de plataforma sobre uma capivara astronauta'
      : 'Exemplo: /ideia bolhas que mudam de gravidade';
    await ctx.reply(`Escreva o conceito depois do comando.\n${exemplos}`);
    return;
  }

  try {
    await ctx.sendChatAction('typing');
    const instrucao = tipo === 'GDD'
      ? 'Crie um documento de design de jogo conciso e utilizável, com: visão geral, público-alvo, plataforma, pilares, ciclo principal, controles, mecânicas, progressão, conteúdo, direção visual/áudio, escopo do primeiro protótipo, riscos e critérios de teste. Marque claramente as suposições; não invente decisões do usuário como se estivessem aprovadas.'
      : 'Organize a ideia em: título provisório, conceito, ciclo principal, mecânica diferencial, desafio/recompensa, escopo mínimo do protótipo e uma próxima decisão. Mantenha conciso e não transforme sugestões em decisões aprovadas.';

    const textoGerado = await gerarComGemini(ctx, ai, pedido, instrucao);
    if (!textoGerado) {
      await ctx.reply('Não consegui gerar conteúdo agora. Tente reformular a ideia.');
      return;
    }

    registrarEventoSlack(ctx, `Conteúdo gerado — ${tipo}`, textoGerado);
    const enviado = await enviarAoDiscord(tipo, textoGerado);
    if (!enviado) {
      await ctx.reply('Configure DISCORD_WEBHOOK_URL na Vercel para habilitar o envio ao Discord.');
      return;
    }

    await ctx.reply(`${tipo} criado e enviado ao canal do Discord configurado.`);
  } catch (erro) {
    registrarFalhaSlack(ctx, `geração/envio de ${tipo}`, erro);
    console.error(`Falha ao gerar ou enviar ${tipo} ao Discord.`);
    await ctx.reply('Não consegui concluir agora. Confira a configuração do Gemini e do webhook do Discord.');
  }
}

async function createBot() {
  const botToken = process.env.BOT_TOKEN;
  const geminiApiKey = process.env.GEMINI_API_KEY;
  const idPermitido = String(process.env.ALLOWED_TELEGRAM_USER_ID || '').trim();

  if (!botToken || !geminiApiKey) {
    throw new Error('Configure BOT_TOKEN e GEMINI_API_KEY.');
  }

  if (!idPermitido) {
    throw new Error('Configure ALLOWED_TELEGRAM_USER_ID para manter o acesso restrito ao proprietário.');
  }

  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey: geminiApiKey });
  const bot = new Telegraf(botToken);

  bot.use(async (ctx, next) => {
    ctx.state.eventosSlack = [];
    const autorizado = String(ctx.from?.id || '') === idPermitido;
    if (!autorizado) return;

    registrarEventoSlack(ctx, 'Mensagem recebida do Telegram', descreverMensagemRecebida(ctx));
    const replyOriginal = ctx.reply.bind(ctx);
    ctx.reply = async (texto, ...args) => {
      registrarEventoSlack(ctx, 'Resposta enviada pelo bot ao Telegram', String(texto ?? ''));
      return replyOriginal(texto, ...args);
    };

    let erroMiddleware = false;
    try {
      if (!autorizado) return;
      return await next();
    } catch (erro) {
      erroMiddleware = true;
      throw erro;
    } finally {
      if (!erroMiddleware) await enviarEventosAoSlack(ctx.state.eventosSlack);
    }
  });

  bot.start((ctx) => ctx.reply(
    'Olá! Sou seu parceiro de Game Design e programação.\n' +
    'Converse normalmente com o Gemini. Para salvar algo no Discord, use /salvar, /ideia ou /gdd.'
  ));

  bot.command('salvar', async (ctx) => {
    await salvarNoDiscord(ctx, 'Conteúdo salvo', extrairArgumento(ctx));
  });

  bot.command('ideia', async (ctx) => {
    await gerarEEnviar(ctx, ai, 'Ideia de jogo');
  });

  bot.command('gdd', async (ctx) => {
    await gerarEEnviar(ctx, ai, 'GDD');
  });

  bot.on('text', async (ctx) => {
    const texto = ctx.message.text.trim();
    if (!texto || texto.startsWith('/')) return;

    try {
      await ctx.sendChatAction('typing');
      const respostaGemini = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: texto,
        config: {
          systemInstruction: [
            'Você é Game Designer e Programador Sênior, parceiro do usuário na criação e evolução de jogos.',
            'Ajude com ideias, mecânicas, roteiros, balanceamento e programação.',
            'Responda em português do Brasil, de forma clara e prática.',
            'Para jogos web, priorize HTML5 e JavaScript/TypeScript, lógica separada da renderização e soluções leves, salvo pedido diferente.',
            'Hoje é ' + dataAtualBrasilia() + ' (horário de Brasília).',
            'Não envie mensagens ao Discord automaticamente. O usuário usa /salvar, /ideia ou /gdd quando quiser compartilhar algo.',
          ].join('\n'),
        },
      });

      const resposta = (respostaGemini.text || '').trim();
      registrarMetricasGemini(ctx, texto, resposta, respostaGemini);
      if (!resposta) {
        await ctx.reply('Não consegui gerar uma resposta. Tente perguntar de outro jeito.');
        return;
      }

      for (let inicio = 0; inicio < resposta.length; inicio += 3900) {
        await ctx.reply(resposta.slice(inicio, inicio + 3900));
      }
    } catch (erro) {
      registrarFalhaSlack(ctx, 'consulta à API Gemini', erro);
      console.error('Falha ao consultar a API Gemini. Confira a conexão e as cotas da API.');
      await ctx.reply('Não consegui responder agora. Confira a conexão e o limite de uso da API e tente novamente.');
    }
  });

  bot.catch(async (erro, ctx) => {
    console.error('Falha ao processar uma atualização do Telegram.');
    if (ctx?.state?.eventosSlack) {
      registrarFalhaSlack(ctx, 'erro não tratado do Telegram', erro);
      try {
        await ctx.reply('Ocorreu um erro no bot. Tente novamente.');
      } catch (_erroAoResponder) {
        // A conversa pode não estar disponível para receber a mensagem de erro.
      }
      await enviarEventosAoSlack(ctx.state.eventosSlack);
      return;
    }

    await enviarRegistroSlack('Erro não tratado do Telegram', formatarErro(erro));
  });

  return bot;
}

module.exports = { createBot, enviarRegistroSlack };
