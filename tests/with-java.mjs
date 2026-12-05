// Runs a command with the portable Java 21 in tests/.jdk first on PATH (the Firebase emulators need
// Java 21+). Leaves the computer's own Java untouched. If tests/.jdk is missing, the system Java is used.
// Usage (from package.json): node with-java.mjs <command...>
import { readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { spawn } from 'node:child_process';

const here = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const jdkRoot = join(here, '.jdk');
const env = { ...process.env };
if (existsSync(jdkRoot)) {
  const jdk = readdirSync(jdkRoot).map((d) => join(jdkRoot, d)).find((d) => existsSync(join(d, 'bin')));
  if (jdk) { env.JAVA_HOME = jdk; env.PATH = join(jdk, 'bin') + delimiter + (env.PATH || env.Path || ''); delete env.Path; }
}
// Java on Windows builds internal pipes from Unix domain sockets created in %TEMP%. With %TEMP% in the
// short "C:\Users\NAME~1\..." form, the emulator died with "Unable to establish loopback connection /
// Invalid argument: connect". Java reads jdk.net.unixdomain.tmpdir first (JDK 21 UnixDomainSocketsUtil),
// so point it at a plain folder here.
const sockDir = join(here, '.tmp');
mkdirSync(sockDir, { recursive: true });
env.JAVA_TOOL_OPTIONS = ((env.JAVA_TOOL_OPTIONS || '') + ' -Djdk.net.unixdomain.tmpdir=' + sockDir).trim();
// Re-quote arguments that contain spaces, so `"node --test x"` reaches the command as one argument.
const cmd = process.argv.slice(2).map((a) => (/\s/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a)).join(' ');
const child = spawn(cmd, { stdio: 'inherit', shell: true, env });
child.on('exit', (code) => process.exit(code ?? 1));
