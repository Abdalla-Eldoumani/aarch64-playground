// node slow-mirror.mjs <all|pool>: an Ubuntu mirror on port 8099 that never stops
// answering and sends 40 kB/s: every file, or only the packages and not the lists.
import http from "node:http";

const slow = process.argv[2] === "all" ? /./ : /^\/ubuntu\/pool\//;
http.createServer(async (request, response) => {
  const headers = {};
  for (const name of ["range", "if-range", "if-modified-since"]) if (request.headers[name]) headers[name] = request.headers[name];
  const from = await fetch(`http://archive.ubuntu.com${request.url}`, { headers });
  const body = Buffer.from(await from.arrayBuffer());
  const out = { "content-length": body.length };
  for (const name of ["last-modified", "content-range", "content-type"]) if (from.headers.get(name)) out[name] = from.headers.get(name);
  response.writeHead(from.status, out);
  if (!slow.test(request.url)) return void response.end(body);
  for (let at = 0; at < body.length && !response.destroyed; at += 4000) {
    response.write(body.subarray(at, at + 4000));
    await new Promise((go) => setTimeout(go, 100));
  }
  response.end();
}).listen(8099, "127.0.0.1");
