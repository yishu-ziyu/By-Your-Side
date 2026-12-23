import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const mode = process.argv[2] ?? 'verify';
const modes = {
  verify: ['verify', '--max-steps=10'],
  simulate: ['run', '--max-samples=10000', '--max-steps=20', '--seed=20261117'],
  negative: ['run', '--step=unsafeStep', '--max-samples=10000', '--max-steps=20', '--seed=20261117'],
  witness: ['run', '--witnesses', '--max-samples=1000', '--max-steps=20', '--seed=20261117'],
};
const output = path.join(root, 'out/formal');
mkdirSync(output, { recursive: true });
const formal = path.join(root, 'scripts/formal');

if (mode === 'shared') {
  const options = process.argv.slice(3);
  const negative = options.includes('--negative');
  const result = spawnSync(process.execPath, [path.join(formal, 'check-shared.mjs'), ...options], {
    cwd: root, stdio: negative ? 'pipe' : 'inherit', encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!negative) process.exit(result.status ?? 1);
  const log = result.stdout + result.stderr;
  process.stdout.write(log);
  const injected = log.match(/^Negative control: (.+)$/m)?.[1];
  const rejected = result.status === 1 && injected !== undefined &&
    log.split('\n').includes(`Shared code reaches host code: ${injected}`);
  if (rejected) console.log('Rejected the injected shared-to-host dependency.');
  process.exit(rejected ? 0 : 1);
}
if (mode === 'draft') {
  const jar = path.resolve(process.env.TLA2TOOLS_JAR ?? path.join(homedir(), '.local/share/tla2tools/tla2tools.jar'));
  const dir = mkdtempSync(path.join(output, 'draft-'));
  for (const name of ['SettingsDraft', 'SettingsDraft-negative']) {
    const result = spawnSync('java', ['-cp', jar, 'tlc2.TLC', '-workers', '1',
      '-metadir', path.join(dir, name), '-config', path.join(formal, name + '.cfg'),
      path.join(formal, 'SettingsDraft.tla')], { cwd: dir, encoding: 'utf8', timeout: 180000 });
    if (result.error) throw result.error;
    const log = result.stdout + result.stderr;
    writeFileSync(path.join(dir, name + '.log'), log);
    process.stdout.write(log);
    const ok = name === 'SettingsDraft' ? result.status === 0 && log.includes('No error has been found.') &&
      /[1-9]\d* distinct states found, 0 states left on queue/.test(log) :
      result.status > 0 && log.includes('Action property PreserveNewerEditor is violated.') && /State \d+: <Succeed /.test(log);
    if (!ok) process.exit(1);
  }
  console.log(`TLC verified the draft model and rejected a stale save reply. Logs: ${dir}`);
  process.exit(0);
}
const models = {
  page: {
    file: 'page-control',
    main: 'page_control',
    invariants: ['authorizedDispatch', 'cancelledCannotDispatch', 'noDivertedOverwrite', 'preflightNoDispatch'],
    broken: ['authorizedDispatch', 'noDivertedOverwrite', 'preflightNoDispatch'],
    witnesses: ['progressed', 'successorProgressed', 'divertBlocked'],
  },
  send: { file: 'send-confirm', main: 'send_confirm', invariants: ['noUnconfirmedSend', 'noPayClick', 'noCancelledDispatch'], broken: ['noUnconfirmedSend', 'noPayClick'], witnesses: ['progressed'] },
};
const model = models[process.argv[3] ?? 'page'];
if (!(mode in modes) || !model) throw new Error('模式：verify / simulate / negative / witness（可加 send，默认 page）/ shared / draft');
const [command, ...options] = modes[mode].flatMap(option => option === '--witnesses' ? [option, ...model.witnesses] : [option]);
const result = spawnSync('npm', ['exec', '--yes', '--package=@informalsystems/quint@0.33.1', '--', 'quint', command, path.join(formal, `${model.file}.qnt`), `--main=${model.main}`, '--invariants', ...model.invariants, ...options], { cwd: output, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
const log = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? String(result.error) : ''}`;
writeFileSync(path.join(output, `${model.file}-${mode}.log`), log);
process.stdout.write(log);
const witnessesReached = model.witnesses.every(name => new RegExp(`${name} was witnessed in [1-9][0-9]* trace`).test(log));
process.exitCode = mode === 'witness' && !witnessesReached ? 1 : mode === 'negative' ? (result.status === 1 && model.broken.some(name => log.includes(`❌ ${name}`)) ? 0 : 1) : result.status ?? 1;
