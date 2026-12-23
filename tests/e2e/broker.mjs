/** Relais MQTT 3.1.1 minimal sur WebSocket, pour essayer les salons sans service extérieur. */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const frame = (data) => {
  const head = data.length < 126 ? Buffer.from([0x82, data.length]) : Buffer.from([0x82, 126, data.length >> 8, data.length & 255]);
  return Buffer.concat([head, data]);
};

export async function startBroker(port) {
  const clients = new Set();
  const server = createServer();
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n`);
    const client = { socket, topics: new Set() };
    clients.add(client);
    let raw = Buffer.alloc(0);
    socket.on('data', (d) => {
      raw = Buffer.concat([raw, d]);
      for (;;) {
        if (raw.length < 2) return;
        let size = raw[1] & 127, at = 2;
        if (size === 126) { if (raw.length < 4) return; size = raw.readUInt16BE(2); at = 4; }
        if (raw.length < at + 4 + size) return;
        const mask = raw.subarray(at, at + 4), body = Buffer.from(raw.subarray(at + 4, at + 4 + size)).map((b, i) => b ^ mask[i % 4]);
        const op = raw[0] & 15;
        raw = raw.subarray(at + 4 + size);
        if (op === 8) { socket.end(); return; }
        packet(client, body);
      }
    });
    const gone = () => clients.delete(client);
    socket.on('close', gone); socket.on('error', gone);
  });
  // Le client envoie un paquet MQTT par trame.
  const packet = (client, p) => {
    let at = 1;
    while (p[at++] & 128);
    const type = p[0] >> 4, body = p.subarray(at);
    if (type === 1) client.socket.write(frame(Buffer.from([0x20, 2, 0, 0])));
    else if (type === 8) { client.topics.add(body.subarray(4, 4 + body.readUInt16BE(2)).toString()); client.socket.write(frame(Buffer.from([0x90, 3, body[0], body[1], 0]))); }
    else if (type === 12) client.socket.write(frame(Buffer.from([0xd0, 0])));
    else if (type === 3) { const topic = body.subarray(2, 2 + body.readUInt16BE(0)).toString(); for (const c of clients) if (c.topics.has(topic)) c.socket.write(frame(p)); }
  };
  await new Promise((r) => server.listen(port, r));
  return { close: () => { for (const c of clients) c.socket.destroy(); server.close(); } };
}
