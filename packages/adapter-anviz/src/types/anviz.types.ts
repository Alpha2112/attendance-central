/** How to reach one Anviz terminal over its TC_B TCP service. */
export interface AnvizConnectionOptions {
  host: string;
  /** Terminal communication port (Anviz default 5010). */
  port: number;
  /** Device code (CH). 0 = broadcast: any terminal answers. */
  deviceId?: number;
  /** Per-request reply timeout. */
  timeoutMs?: number;
}
