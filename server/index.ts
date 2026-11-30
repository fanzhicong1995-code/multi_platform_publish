import path from 'node:path';

import { createApp } from './app.ts';
import { loadConfig, loadEnvFile } from './config.ts';
import { formatShanghai } from './time.ts';

loadEnvFile();
const config = loadConfig();
const started = createApp({
  dataDir: config.dataDir,
  sessionSecret: config.sessionSecret,
  uploadsDir: config.uploadsDir,
  uploadMaxBytes: config.uploadMaxBytes,
  serveStatic: config.serveStatic,
  distDir: path.resolve('dist'),
});

const recovered = started.recoverInterrupted();
if (recovered > 0) {
  console.log(`已处理 ${recovered} 个中断中的发布记录。请在任务页核对状态。`);
}

const timer = setInterval(() => {
  void started.processDueJobs().catch((error: unknown) => {
    console.error('调度失败');
    console.error(error instanceof Error ? error.name : error);
  });
}, config.schedulerIntervalMs);
timer.unref?.();

const server = started.app.listen(config.port, config.host, () => {
  const base = `http://${config.host}:${config.port}`;
  console.log(`稿台服务已启动：${base}`);
  console.log(`时区：Asia/Shanghai，当前北京时间 ${formatShanghai(new Date())}`);
  if (config.serveStatic) {
    console.log('页面和接口都由这个进程提供。');
  } else {
    console.log('当前是接口模式。开发界面通常在 http://127.0.0.1:5173');
  }
});

function shutdown() {
  clearInterval(timer);
  server.close(() => {
    started.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
