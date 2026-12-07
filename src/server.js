const { createApp, loadConfig } = require('./app');

(async () => {
  const config = loadConfig();
  const { app, close } = await createApp(config);
  const server = app.listen(config.port, () => {
    console.log(`AI Tool Registry listening on ${config.port} (dashboard access: ${config.dashboardAccess}, Google sign-in: ${config.google.enabled ? 'on' : 'off'})`);
  });
  const shutdown = () => {
    server.close();
    close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
})().catch((err) => {
  console.error('Startup failed:', err.message);
  process.exit(1);
});
