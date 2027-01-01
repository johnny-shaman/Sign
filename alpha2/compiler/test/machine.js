/** ASM の束を、的の道具で組んで走らせる。Windows からは WSL の中で（束ねて1回だけ起こす）。 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { readOption } from "../option.js";

const here = fileURLToPath(new URL("../", import.meta.url));
const win = process.platform === "win32";
export const inside = (p) => (win ? p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`) : p);

const option = readOption();
const HOW = Object.fromEntries(Object.entries(option.targets).map(([t, o]) => [t, { as: o.as.join(" "), ld: o.ld.join(" "), run: o.run.join(" ") }]));

export function shell(script, timeout = 100_000) {
  const [head, ...rest] = [...option.host, "bash", "-s"];
  const r = spawnSync(head, rest, { input: script, encoding: "utf8", timeout, maxBuffer: 1 << 28 });
  if (r.error) throw r.error;
  return r;
}

/** programs: ASM の字面の並び → { out, err, code } の並び。sizes は、足場の置き場の大きさを替える時の { 名前: 大きさ }、flags は ld に足す字面。 */
export function runAll(programs, target = "x64", limit = 5, sizes = {}, flags = "") {
  const { as, ld, run } = HOW[target];
  const dir = fs.mkdtempSync(`${here}test/.build-`);
  try {
    programs.forEach((asm, i) => fs.writeFileSync(`${dir}/p${i}.s`, asm));
    const script = `d=$(mktemp -d); cp ${inside(dir)}/*.s $d/; cd $d
sed ${["-e ''", ...Object.entries(sizes).map(([k, v]) => `-e 's/\\(\\.set ${k}, \\)[^/#]*/\\1${v} /'`)].join(" ")} ${inside(here)}runtime/${target}-linux.s >rt.s
${as} -o rt.o rt.s || exit 1
one() { ${as} -o $1.o $1.s 2>$1.err && ${ld} ${flags} -o $1.x $1.o rt.o 2>>$1.err && { timeout ${limit} ${run} ./$1.x >$1.out 2>>$1.err; echo $? >$1.code; } || echo as >$1.code; }
export -f one
ls p*.s | sed 's/\\.s$//' | xargs -P 6 -I{} bash -c 'one {}'
tar -cf - p*.out p*.err p*.code 2>/dev/null | base64 -w0
cd /; rm -rf "$d"`;
    const r = shell(script);
    if (r.status !== 0 && !r.stdout) throw new Error(r.stderr);
    const files = untar(Buffer.from(r.stdout, "base64"));
    return programs.map((_, i) => ({ out: files.get(`p${i}.out`) ?? "", err: files.get(`p${i}.err`) ?? "", code: (files.get(`p${i}.code`) ?? "?").trim() }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
function untar(b) {
  const files = new Map();
  for (let i = 0; i + 512 <= b.length && b[i]; ) {
    const name = b.toString("utf8", i, i + 100).replace(/\0.*$/s, "");
    const size = parseInt(b.toString("utf8", i + 124, i + 136), 8);
    files.set(name, b.toString("utf8", i + 512, i + 512 + size));
    i += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
