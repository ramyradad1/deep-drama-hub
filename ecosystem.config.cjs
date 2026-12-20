module.exports = {
  apps: [
    {
      name: 'deep-drama-hub',
      script: './gui.mjs',
      args: '--no-open',
      autorestart: true,
      watch: false,
      restart_delay: 3000,
      exp_backoff_restart_delay: 100,
      max_restarts: 999999,
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: 17321,
      },
    },
    {
      name: 'deep-drama-autopilot',
      script: './dd-download.mjs',
      args: '--autopilot-all',
      autorestart: true,
      watch: false,
      restart_delay: 5000,
      exp_backoff_restart_delay: 200,
      max_restarts: 999999,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
