import { createConnection, type Socket } from 'node:net';
import { type AppLogger } from '@attendance/logging';
import { type AnvizConnectionOptions } from '../types/anviz.types.js';
import {
  AnvizCommand,
  DownloadMode,
  RECORDS_PER_PAGE,
  RETURN_CODES,
  buildRequest,
  decodeAscii,
  decodeDateTime,
  decodeRecordInfo,
  decodeRecordPage,
  encodeDateTime,
  takeResponses,
  type AnvizRecord,
  type AnvizRecordInfo,
  type AnvizResponse,
} from './tcb-protocol.js';

/** A terminal reply with a non-zero return code. */
export class AnvizCommandError extends Error {
  constructor(
    public readonly command: number,
    public readonly ret: number,
  ) {
    super(
      `Anviz command 0x${command.toString(16)} refused by the terminal: ${
        RETURN_CODES[ret] ?? `code 0x${ret.toString(16)}`
      }`,
    );
    this.name = 'AnvizCommandError';
  }
}

/** Upper bound on pages in one download (25 × 4000 = 100 000 records). */
const MAX_PAGES = 4000;

/**
 * One TCP session with an Anviz terminal (TC_B protocol, see tcb-protocol.ts).
 * Commands run strictly one at a time; each waits for the reply whose ACK is
 * command + 0x80. Unsolicited real-time records (0x5F) arriving in between are
 * ignored — collection reads the terminal's log, which also holds them.
 */
export class AnvizSession {
  private socket: Socket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private waiter: {
    command: number;
    resolve: (r: AnvizResponse) => void;
    reject: (e: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;
  private closedError: Error | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly timeoutMs: number;
  private readonly ch: number;

  constructor(
    private readonly options: AnvizConnectionOptions,
    private readonly logger?: AppLogger,
  ) {
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.ch = options.deviceId ?? 0;
  }

  public async connect(): Promise<void> {
    if (this.socket) return;
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: this.options.host, port: this.options.port });
      const fail = (err: Error) => {
        socket.destroy();
        reject(err);
      };
      socket.setTimeout(this.timeoutMs, () =>
        fail(new Error(`timed out after ${this.timeoutMs} ms`)),
      );
      socket.once('error', fail);
      socket.once('connect', () => {
        socket.removeListener('error', fail);
        socket.setTimeout(0);
        socket.setNoDelay(true);
        this.socket = socket;
        socket.on('data', (chunk: Buffer) => this.onData(chunk));
        socket.on('error', (err) => this.onClosed(err));
        socket.on('close', () => this.onClosed(new Error('connection closed by the terminal')));
        resolve();
      });
    });
  }

  /**
   * Closes the connection and waits until it is fully closed (bounded), so the
   * next session to a single-client terminal does not race the old one.
   */
  public async close(): Promise<void> {
    const s = this.socket;
    this.socket = null;
    if (!s || s.destroyed) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        s.destroy();
        resolve();
      }, 1000);
      s.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      s.end();
    });
  }

  private onData(chunk: Buffer): void {
    const { frames, rest } = takeResponses(Buffer.concat([this.buffer, chunk]));
    this.buffer = rest;
    for (const frame of frames) {
      const w = this.waiter;
      if (w && frame.ack === ((w.command + 0x80) & 0xff)) {
        clearTimeout(w.timer);
        this.waiter = null;
        w.resolve(frame);
      } else if (frame.ack !== ((AnvizCommand.REALTIME_RECORD + 0x80) & 0xff)) {
        this.logger?.debug?.({ ack: frame.ack }, 'Ignoring unexpected Anviz frame');
      }
    }
  }

  private onClosed(err: Error): void {
    this.closedError = err;
    this.socket = null;
    const w = this.waiter;
    if (w) {
      clearTimeout(w.timer);
      this.waiter = null;
      w.reject(err);
    }
  }

  /** Sends one command and returns the reply data (throws on a refusal). */
  public request(command: number, data: Uint8Array = new Uint8Array(0)): Promise<Buffer> {
    const run = async (): Promise<Buffer> => {
      if (!this.socket) {
        if (this.closedError) throw this.closedError;
        await this.connect();
      }
      const reply = await new Promise<AnvizResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiter = null;
          reject(
            new Error(
              `No reply to Anviz command 0x${command.toString(16)} in ${this.timeoutMs} ms`,
            ),
          );
        }, this.timeoutMs);
        this.waiter = { command, resolve, reject, timer };
        this.socket!.write(buildRequest(command, data, this.ch));
      });
      if (reply.ret !== 0) throw new AnvizCommandError(command, reply.ret);
      return reply.data;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Terminal clock as a wall time `YYYY-MM-DD HH:MM:SS`. */
  public async getDateTime(): Promise<string> {
    const wall = decodeDateTime(await this.request(AnvizCommand.GET_DATETIME));
    if (!wall) throw new Error('The terminal returned an invalid date/time');
    return wall;
  }

  public async setDateTime(wall: string): Promise<void> {
    await this.request(AnvizCommand.SET_DATETIME, encodeDateTime(wall));
  }

  public async getRecordInfo(): Promise<AnvizRecordInfo> {
    return decodeRecordInfo(await this.request(AnvizCommand.GET_RECORD_INFO));
  }

  /** Firmware string (first 8 bytes of the device configuration), best effort. */
  public async getFirmware(): Promise<string | undefined> {
    try {
      return decodeAscii(await this.request(AnvizCommand.GET_INFO), 0, 8) || undefined;
    } catch {
      return undefined;
    }
  }

  /** Model name, best effort (not every firmware answers). */
  public async getModel(): Promise<string | undefined> {
    try {
      return decodeAscii(await this.request(AnvizCommand.GET_DEVICE_TYPE)) || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Downloads records page by page (25 each) until the terminal returns an
   * empty page or `limit` is reached. mode NEW = only records not yet marked
   * collected; ALL = the whole log (read-only, nothing is marked).
   */
  public async downloadRecords(mode: 'NEW' | 'ALL', limit = Infinity): Promise<AnvizRecord[]> {
    const out: AnvizRecord[] = [];
    let param: number = mode === 'NEW' ? DownloadMode.NEW : DownloadMode.ALL;
    for (let page = 0; page < MAX_PAGES && out.length < limit; page++) {
      const want = Math.min(RECORDS_PER_PAGE, limit - out.length);
      const records = decodeRecordPage(
        await this.request(AnvizCommand.DOWNLOAD_RECORDS, Buffer.from([param, want])),
      );
      out.push(...records);
      if (records.length < want) break;
      param = DownloadMode.CONTINUE;
    }
    return out;
  }

  /**
   * Marks the first `count` new records as collected, so the next NEW download
   * starts after them. Called only after those records were safely stored.
   */
  public async clearNewRecords(count: number): Promise<void> {
    if (count <= 0) return;
    const n = Math.min(count, 0xffffff);
    await this.request(
      AnvizCommand.CLEAR_RECORDS,
      Buffer.from([2, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]),
    );
  }
}
