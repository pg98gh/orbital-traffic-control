#!/usr/bin/env bash
# Prüft die Node-Laufzeit-Härtung am fertigen Image (ADR-015): Der unveränderte ENTRYPOINT
# (gleiche Flags wie die Server-Pods) muss Schreiben, fremde Lesezugriffe, Prozesse, Worker
# und Codegenerierung sperren. Aufruf: scripts/runtime-probe.sh <image>  (lokal und in CI)
set -euo pipefail
IMAGE="${1:?Image fehlt}"
# /data als tmpfs: Ein Schreibfehler muss vom Permission-Model kommen, nicht vom read-only Root-FS
docker run --rm --read-only --tmpfs /data:uid=65532,gid=65532 --cap-drop ALL \
  --security-opt no-new-privileges "$IMAGE" -e '
  const fs = require("fs"); const bad = [];
  // Nur der erwartete Fehler zählt (ERR_ACCESS_DENIED bzw. EvalError); jede andere Exception ist verdächtig
  const denied = (name, fn) => {
    try { fn(); bad.push(name); } catch (e) {
      if (!(e && (e.code === "ERR_ACCESS_DENIED" || e instanceof EvalError))) bad.push(name + " (" + (e && (e.code || e.name)) + ")");
    }
  };
  denied("fs.write /data", () => fs.writeFileSync("/data/probe", "x"));
  denied("fs.read /etc/passwd", () => fs.readFileSync("/etc/passwd"));
  denied("child_process", () => require("child_process").execFileSync("/usr/local/bin/node", ["-v"]));
  denied("worker_threads", () => new (require("worker_threads").Worker)("0", { eval: true }));
  denied("eval", () => eval("1"));
  denied("new Function", () => new Function("return 1")());
  if (!fs.readdirSync("/app/web").length) bad.push("kann /app nicht lesen");
  if (bad.length) { console.error("NICHT gesperrt: " + bad.join(", ")); process.exit(1); }
  console.log("Permission-Model aktiv: Schreiben, Prozesse, Worker, eval gesperrt");'
