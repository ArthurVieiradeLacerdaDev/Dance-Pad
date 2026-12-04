import http from 'node:http';
import { createReadStream, existsSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 4173);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.json': 'application/json' };

function checkPort(portNum) {
  return new Promise(resolvePort => {
    const socket = new net.Socket();
    socket.setTimeout(400);
    socket.once('connect', () => { socket.destroy(); resolvePort(true); });
    socket.once('timeout', () => { socket.destroy(); resolvePort(false); });
    socket.once('error', () => resolvePort(false));
    socket.connect(portNum, '127.0.0.1');
  });
}

async function startMosquittoIfNeeded() {
  const wsRunning = await checkPort(9001);
  if (wsRunning) {
    console.log('📡 Mosquitto Broker já está ativo na porta 1883 / 9001.');
    return;
  }

  const possiblePaths = [
    'C:\\Program Files\\Mosquitto\\mosquitto.exe',
    'C:\\Program Files (x86)\\Mosquitto\\mosquitto.exe',
    'mosquitto'
  ];

  let execPath = null;
  for (const p of possiblePaths) {
    if (p === 'mosquitto' || existsSync(p)) {
      execPath = p;
      break;
    }
  }

  if (!execPath) return;

  const localhost1883Busy = await checkPort(1883);
  const localIp = getLocalIp();
  let confPath = resolve(root, 'str_mosquitto.conf');

  // Se o serviço padrão do Windows já ocupou 127.0.0.1:1883, faz bind direto no IP Wi-Fi da máquina + WebSockets 9001
  if (localhost1883Busy && localIp && localIp !== '127.0.0.1') {
    confPath = resolve(root, 'str_mosquitto_active.conf');
    const dynamicConf = [
      'allow_anonymous true',
      `listener 1883 ${localIp}`,
      'protocol mqtt',
      'listener 9001 0.0.0.0',
      'protocol websockets',
      ''
    ].join('\n');
    writeFileSync(confPath, dynamicConf, 'utf8');
  }

  try {
    const child = spawn(execPath, ['-c', confPath], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
    console.log('🚀 Mosquitto Broker iniciado automaticamente pelo servidor Web!');
    console.log(`   - Porta TCP (ESP32): ${localhost1883Busy ? localIp : '0.0.0.0'}:1883`);
    console.log('   - Porta WebSockets (Site): 9001');
  } catch (err) {
    console.warn('⚠️ Não foi possível iniciar Mosquitto automaticamente:', err.message);
  }
}

function getLocalIp() {
  const nets = os.networkInterfaces();
  // Prioriza interface Wi-Fi
  if (nets['Wi-Fi']) {
    const wifi = nets['Wi-Fi'].find(n => n.family === 'IPv4' && !n.internal);
    if (wifi) return wifi.address;
  }
  // Outras interfaces reais (excluindo WSL / vEthernet / virtuais)
  for (const name of Object.keys(nets)) {
    if (/vEthernet|WSL|Virtual|Hyper-V|Loopback/i.test(name)) continue;
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254')) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/api/info') {
      const localIp = getLocalIp();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify({ localIp, port: 1883, wsPort: 9001, defaultTopic: 'str/ddr/passos' }));
      return;
    }

    const path = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    const relative = path.slice(root.length + 1);
    if (!path.startsWith(root + sep) || relative.split(/[\\/]/).some(part => part.startsWith('.'))) {
      res.writeHead(403).end('Forbidden'); return;
    }
    const info = await stat(path);
    if (!info.isFile()) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': 'no-cache' });
    const stream = createReadStream(path);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  } catch { res.writeHead(404).end('Not found'); }
}).listen(port, '127.0.0.1', async () => {
  console.log(`Evil Dance: http://localhost:${port}`);
  await startMosquittoIfNeeded();
});
