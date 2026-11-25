const { Telegraf } = require('telegraf');

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.6-flash';
const DISCORD_CONTENT_LIMIT = 1800;
const DISCORD_MESSAGE_PREFIX = '📌 Épicos — ';

function dataAtualBrasilia() {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(new Date());
}

function extrairArgumento(ctx) {
  const texto = ctx.message?.text || '';
  return texto.replace(/^\/[^\s]+(?:@\S+)?\s*/u, '').trim();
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

async function gerarComGemini(ai, texto, instrucaoExtra = '') {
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

  return (resultado.text || '').trim();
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
  } catch (_erro) {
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

    const textoGerado = await gerarComGemini(ai, pedido, instrucao);
    if (!textoGerado) {
      await ctx.reply('Não consegui gerar conteúdo agora. Tente reformular a ideia.');
      return;
    }

    const enviado = await enviarAoDiscord(tipo, textoGerado);
    if (!enviado) {
      await ctx.reply('Configure DISCORD_WEBHOOK_URL na Vercel para habilitar o envio ao Discord.');
      return;
    }

    await ctx.reply(`${tipo} criado e enviado ao canal do Discord configurado.`);
  } catch (_erro) {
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
    if (String(ctx.from?.id || '') !== idPermitido) return;
    return next();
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
      if (!resposta) {
        await ctx.reply('Não consegui gerar uma resposta. Tente perguntar de outro jeito.');
        return;
      }

      for (let inicio = 0; inicio < resposta.length; inicio += 3900) {
        await ctx.reply(resposta.slice(inicio, inicio + 3900));
      }
    } catch (_erro) {
      console.error('Falha ao consultar a API Gemini. Confira a conexão e as cotas da API.');
      await ctx.reply('Não consegui responder agora. Confira a conexão e o limite de uso da API e tente novamente.');
    }
  });

  bot.catch(async (_erro, ctx) => {
    console.error('Falha ao processar uma atualização do Telegram.');
    try {
      await ctx.reply('Ocorreu um erro no bot. Tente novamente.');
    } catch (_erroAoResponder) {
      // A conversa pode não estar disponível para receber a mensagem de erro.
    }
  });

  return bot;
}

module.exports = { createBot };
