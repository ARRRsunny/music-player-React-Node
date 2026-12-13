import fs from 'fs';
import path from 'path';
import os from 'os';
import selfsigned from 'selfsigned';

export function getLanIPv4Addresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (
        iface.family === 'IPv4' &&
        !iface.internal &&
        !iface.address.startsWith('169.254.')
      ) {
        ips.push(iface.address);
      }
    }
  }
  ips.sort((a, b) => {
    const score = (ip) => {
      if (ip.startsWith('192.168.')) return 0;
      if (ip.startsWith('10.')) return 1;
      if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
      return 3;
    };
    return score(a) - score(b);
  });
  return ips;
}

export async function ensureTlsCertificate(certDir, lanIps = getLanIPv4Addresses()) {
  fs.mkdirSync(certDir, { recursive: true });
  const certPath = path.join(certDir, 'cert.json');
  const ipStrings = [...lanIps].sort();

  if (fs.existsSync(certPath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(certPath, 'utf8'));
      const sameIps =
        Array.isArray(cached.ips) &&
        cached.ips.length === ipStrings.length &&
        cached.ips.every((v, idx) => v === ipStrings[idx]);
      if (sameIps && cached.cert && cached.private) {
        return cached;
      }
    } catch {
      // Regenerate if corrupt
    }
  }

  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 2, value: os.hostname() },
    { type: 7, ip: '127.0.0.1' },
    ...ipStrings.map((ip) => ({ type: 7, ip })),
  ];

  const generated = await selfsigned.generate(
    [
      { name: 'commonName', value: 'Music Player Sync Hub' },
      { name: 'organizationName', value: 'MusicPlayerSync' },
    ],
    {
      keySize: 2048,
      days: 365,
      algorithm: 'sha256',
      extensions: [
        { name: 'basicConstraints', cA: true },
        { name: 'subjectAltName', altNames },
      ],
    }
  );

  const payload = {
    cert: generated.cert,
    private: generated.private,
    fingerprint: generated.fingerprint,
    ips: ipStrings,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(certPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  return payload;
}
