require('dotenv').config();

const { createBot, enviarRegistroSlack } = require('./bot');

async function main() {
  const bot = await createBot();

  process.once('SIGINT', () => bot.stop('SIGINT'));
  process.once('SIGTERM', () => bot.stop('SIGTERM'));

  await bot.launch();
  console.log('Meu Agente A30 está rodando em modo local.');
}

if (require.main === module) {
  main().catch(async (erro) => {
    console.error(
      'Não consegui iniciar. Confira as dependências, o Node e as variáveis do .env.'
    );
    await enviarRegistroSlack('Falha ao iniciar o bot local', erro?.message || erro);
    process.exitCode = 1;
  });
}
