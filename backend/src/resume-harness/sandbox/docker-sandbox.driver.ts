import { Injectable, Logger } from '@nestjs/common';
import { HarnessContextFile } from '../harness/harness.types';
import { execFile } from 'child_process';
import {
  ExecResult,
  ReapedSandbox,
  SandboxExecOptions,
  SandboxDriver,
  SandboxSpec,
} from './sandbox-driver.interface';

/** Result of one `docker …` invocation. */
export interface DockerRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type DockerRunner = (
  argv: string[],
  stdin?: string,
  timeoutMs?: number,
  /** Called with each stdout chunk as it arrives, when streaming. */
  onChunk?: (chunk: string) => void,
) => Promise<DockerRunResult>;

export interface DockerSandboxOptions {
  image: string;
  workdir: string;
  ttlSeconds: number;
  /** Docker network to join. Must be the one the LiteLLM proxy is on. */
  network?: string;
  /** Injected in tests; defaults to spawning the real `docker` binary. */
  run?: DockerRunner;
}

/**
 * Per-session sandboxes on the local Docker daemon.
 *
 * This is the driver the resume flow actually runs on. It replaced the LiteLLM
 * Agent Platform, which turned out to publish no image and to expose no
 * documented sandbox API — the client written against it was guessing. Docker
 * is already required by this repo (Mongo, the LiteLLM proxy), so talking to
 * the daemon directly removed a service rather than adding one.
 *
 * Two rules hold throughout:
 *
 * 1. **Everything is argv, never a shell string.** Container names, env values
 *    and harness prompts all come from user data or model output. Composing
 *    them into `sh -c` would be a command-injection hole; `execFile` with an
 *    argv array cannot be reparsed. File contents go over stdin for the same
 *    reason — LaTeX is mostly backslashes and braces.
 * 2. **The container is the boundary.** The harness runs with no approval
 *    prompts because it cannot reach outside the workspace, so the container
 *    must stay unprivileged and network-limited to the proxy.
 */
@Injectable()
export class DockerSandboxDriver implements SandboxDriver {
  private readonly logger = new Logger(DockerSandboxDriver.name);
  private readonly image: string;
  private readonly workdir: string;
  private readonly ttlSeconds: number;
  private readonly network?: string;
  private readonly run: DockerRunner;

  constructor(opts: DockerSandboxOptions) {
    this.image = opts.image;
    this.workdir = opts.workdir;
    this.ttlSeconds = opts.ttlSeconds;
    this.network = opts.network;
    this.run = opts.run ?? defaultDockerRunner;
  }

  isConfigured(): boolean {
    // The binary is the only requirement; whether the daemon is up is `ping`.
    return true;
  }

  async ping(): Promise<boolean> {
    const res = await this.run(['info', '--format', '{{.ServerVersion}}'], undefined, 5000);
    return res.code === 0;
  }

  async create(spec: SandboxSpec): Promise<string> {
    const argv = [
      'run',
      '-d',
      '--name',
      spec.name,
      '-w',
      spec.workdir,
      // Unprivileged and capability-stripped: the harness needs to edit files
      // and run latexmk, nothing that requires elevation.
      '--security-opt',
      'no-new-privileges',
      '--cap-drop',
      'ALL',
      // The image's API healthcheck does not apply to this sleeping sandbox.
      '--no-healthcheck',
      // Bound the blast radius of a runaway agent loop. Ceiling, not a
      // reservation — idle is a sleep. 512m is too tight for LibreOffice; OOM
      // is a failed compile, not a second container.
      '--memory',
      '1g',
      '--pids-limit',
      '512',
    ];

    // The sandbox must sit on the proxy's network: the harness talks to
    // LiteLLM by service name, and on the default bridge 'localhost' would be
    // the sandbox itself.
    if (this.network) argv.push('--network', this.network);

    for (const [key, value] of Object.entries(spec.env)) {
      // One argv element per variable — the value is never parsed by a shell.
      argv.push('-e', `${key}=${value}`);
    }
    for (const [key, value] of Object.entries(spec.labels ?? {})) {
      argv.push('--label', `${key}=${value}`);
    }

    // `sleep` keeps the container alive so turns can exec into it; the TTL is
    // the backstop that reaps a session nobody ended.
    argv.push(spec.image, 'sleep', String(spec.ttlSeconds));

    const res = await this.run(argv);
    if (res.code !== 0) {
      throw new Error(`docker run failed: ${res.stderr.trim() || res.stdout.trim()}`);
    }

    this.logger.log(`Sandbox container ${spec.name} started from ${spec.image}`);
    // Address the container by the name we chose, not the returned id: it is
    // derived from the session, so it stays legible in `docker ps`.
    return spec.name;
  }

  async putFiles(
    id: string,
    files: HarnessContextFile[],
  ): Promise<void> {
    if (!files.length) return;
    for (const file of files) {
      if (
        !file.path ||
        file.path.startsWith('/') ||
        file.path.includes('\\') ||
        file.path.includes(':') ||
        file.path.split('/').some((part) => !part || part === '.' || part === '..')
      ) {
        throw new Error(`Invalid sandbox file path: ${file.path}`);
      }
      if (file.contents === undefined && !Buffer.isBuffer(file.bytes)) {
        throw new Error(`Invalid sandbox file contents: ${file.path}`);
      }
    }

    // One exec for the whole context avoids a Docker round trip per file.
    // The script and base directory are fixed argv; file names and content
    // travel as JSON over stdin and are never interpreted by a shell.
    const script = [
      'import json, pathlib, sys',
      'import base64',
      'base = pathlib.Path(sys.argv[1]).resolve()',
      'for item in json.load(sys.stdin):',
      '    target = (base / item["path"]).resolve()',
      '    if not target.is_relative_to(base): raise ValueError("invalid path")',
      '    target.parent.mkdir(parents=True, exist_ok=True)',
      '    if item.get("encoding") == "base64": target.write_bytes(base64.b64decode(item["contents"], validate=True))',
      '    else: target.write_text(item["contents"], encoding="utf-8")',
    ].join('\n');
    const res = await this.run(
      ['exec', '-i', id, 'python3', '-c', script, this.workdir],
      JSON.stringify(files.map((file) => Buffer.isBuffer(file.bytes)
        ? { path: file.path, contents: file.bytes.toString('base64'), encoding: 'base64' }
        : { path: file.path, contents: file.contents })),
    );
    if (res.code !== 0) {
      throw new Error(`writing sandbox context failed: ${res.stderr.trim()}`);
    }
  }

  async readFile(id: string, path: string): Promise<string | null> {
    const b64 = await this.readFileBase64(id, path);
    return b64 === null ? null : Buffer.from(b64, 'base64').toString('utf8');
  }

  async readFileBase64(id: string, path: string): Promise<string | null> {
    // base64 in the container so a PDF survives the trip unmangled.
    const res = await this.run([
      'exec',
      id,
      'sh',
      '-c',
      // The only `sh -c` in this file, and its argument is a fixed string —
      // the path arrives as $0, so it is never parsed as shell syntax.
      'base64 "$0" 2>/dev/null | tr -d "\\n"',
      `${this.workdir}/${path}`,
    ]);
    if (res.code !== 0 || !res.stdout.trim()) return null;
    return res.stdout.trim();
  }

  async exec(
    id: string,
    command: string[],
    opts: SandboxExecOptions = {},
  ): Promise<ExecResult> {
    const argv = ['exec', '-w', opts.cwd || this.workdir];
    for (const [key, value] of Object.entries(opts.env ?? {})) {
      argv.push('-e', `${key}=${value}`);
    }
    argv.push(id, ...command);
    const res = await this.run(
      argv,
      undefined,
      (opts.timeoutSeconds ?? 900) * 1000,
    );
    return { exitCode: res.code, stdout: res.stdout, stderr: res.stderr };
  }

  /**
   * Like `exec`, but reports stdout as it arrives.
   *
   * A harness turn runs for tens of seconds. Without this the candidate gets a
   * spinner and no way to distinguish a model thinking from a hung container,
   * so the screen streams the agent's own narration instead.
   */
  async execStream(
    id: string,
    command: string[],
    onChunk: (chunk: string) => void,
    opts: SandboxExecOptions = {},
  ): Promise<ExecResult> {
    const argv = ['exec', '-w', opts.cwd || this.workdir];
    for (const [key, value] of Object.entries(opts.env ?? {})) {
      argv.push('-e', `${key}=${value}`);
    }
    argv.push(id, ...command);
    const res = await this.run(
      argv,
      undefined,
      (opts.timeoutSeconds ?? 900) * 1000,
      onChunk,
    );
    return { exitCode: res.code, stdout: res.stdout, stderr: res.stderr };
  }

  async destroy(id: string): Promise<void> {
    // A missing container is already stopped; a daemon failure is not.
    const res = await this.run(['rm', '-f', id]);
    if (res.code !== 0 && !/no such container/i.test(res.stderr)) {
      throw new Error(`Could not stop sandbox ${id}`);
    }
  }

  async sweepExpired(now = new Date()): Promise<ReapedSandbox[]> {
    const format =
      '{"sandboxId":{{json .ID}},"app":{{json (.Label "app")}},"surface":{{json (.Label "surface")}},"sessionId":{{json (.Label "session")}},"expiresAt":{{json (.Label "expiresAt")}}}';
    const listed = await this.run([
      'ps',
      '-a',
      '--filter',
      'label=app=jobocate',
      '--filter',
      'label=surface=resume-harness',
      '--format',
      format,
    ]);
    if (listed.code !== 0) {
      throw new Error(
        `listing expired sandboxes failed: ${listed.stderr.trim() || listed.stdout.trim()}`,
      );
    }

    const reaped: ReapedSandbox[] = [];
    for (const line of listed.stdout.split(/\r?\n/)) {
      if (!line) continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      const { sandboxId, app, surface, sessionId, expiresAt } = row;
      if (
        typeof sandboxId !== 'string' ||
        !/^[a-f0-9]{12,64}$/i.test(sandboxId) ||
        typeof expiresAt !== 'string'
      ) {
        continue;
      }
      const expiry = Date.parse(expiresAt);
      if (
        app !== 'jobocate' ||
        surface !== 'resume-harness' ||
        !Number.isFinite(expiry) ||
        expiry >= now.getTime()
      ) {
        continue;
      }

      const removed = await this.run(['rm', '-f', sandboxId]);
      if (removed.code === 0) {
        reaped.push({
          sandboxId,
          sessionId: typeof sessionId === 'string' && sessionId
            ? sessionId
            : undefined,
        });
      } else {
        this.logger.warn(
          `Expired sandbox ${sandboxId} teardown: ${removed.stderr.trim()}`,
        );
      }
    }
    return reaped;
  }
}

/** Spawns the real `docker` binary. */
export const defaultDockerRunner: DockerRunner = (
  argv,
  stdin,
  timeoutMs = 900_000,
  onChunk,
) =>
  new Promise((resolve) => {
    const child = execFile(
      'docker',
      argv,
      { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const timedOut = Boolean((err as any)?.killed || (err as any)?.code === 'ETIMEDOUT');
        resolve({
          code: timedOut ? 124 : err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0,
          stdout: stdout ?? '',
          stderr: timedOut ? `Docker command timed out after ${Math.round(timeoutMs / 1000)} seconds.` : stderr ?? '',
        });
      },
    );
    // The callback above still delivers the complete output; this only adds a
    // live tap so the caller can forward progress before the process exits.
    if (onChunk) {
      child.stdout?.on('data', (d) => onChunk(String(d)));
      child.stderr?.on('data', (d) => onChunk(String(d)));
    }
    if (stdin === undefined) child.stdin?.end();
    else child.stdin?.end(stdin);
  });
