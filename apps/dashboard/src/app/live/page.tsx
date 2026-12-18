'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Radio,
  Pause,
  Play,
  CheckCircle2,
  Sparkles,
  RefreshCw,
  ShieldCheck,
  Zap,
  Fingerprint as FingerprintIcon,
  X,
  Copy,
  Check,
  Plus,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Can } from '@/components/can';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatTile } from '@/components/stat-tile';
import { copyText } from '@/lib/clipboard';
import { restrictionFromError } from '@/components/feature-gate';
import { useEntitlements } from '@/lib/entitlements';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export interface LivePunch {
  id: number;
  eventDate: string;
  employeeId: string;
  employeeName: string;
  department: string;
  deviceId: number;
  deviceCode: string;
  deviceName: string;
  organizationCode?: string | null;
  vendor: 'HIKVISION' | 'ZKTECO' | 'SUPREMA' | string;
  punchType: 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN' | string;
  verificationType: 'FACE' | 'FINGERPRINT' | 'CARD' | 'PIN' | 'QR' | string;
  punchTime: string;
  punchTimeUtc: string;
  receivedAt: string;
  source: string;
  cardNo?: string;
  fingerprint: string;
}

export default function LiveStreamPage() {
  const [isLive, setIsLive] = useState(true);
  const [punches, setPunches] = useState<LivePunch[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedPunch, setSelectedPunch] = useState<LivePunch | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [copiedFingerprint, setCopiedFingerprint] = useState(false);

  // Simulation modal state
  const [isSimulateOpen, setIsSimulateOpen] = useState(false);
  const [simEmployeeId, setSimEmployeeId] = useState('EMP-1001');
  const [simVendorUserId, setSimVendorUserId] = useState('1001');
  const [simDeviceCode, setSimDeviceCode] = useState('');
  // The workspace's own terminals (the API scopes /devices to the workspace).
  const [simDevices, setSimDevices] = useState<
    Array<{ device_code: string; name: string; vendor: string }>
  >([]);
  const [simPunchType, setSimPunchType] = useState<'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN'>('IN');
  const [simVerification, setSimVerification] = useState<'FACE' | 'FINGERPRINT' | 'CARD' | 'PIN'>(
    'FACE',
  );
  const [simCardNo, setSimCardNo] = useState('CRD-88910');
  const [simLoading, setSimLoading] = useState(false);

  const fetchLivePunches = useCallback(async () => {
    try {
      const res = await fetch('/api/punches/live?limit=30');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          setPunches(data);
        }
      }
    } catch {
      // ignore transient fetch error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLivePunches();
  }, [fetchLivePunches]);

  useEffect(() => {
    if (!isLive) return;
    const interval = setInterval(() => {
      fetchLivePunches();
    }, 1000);
    return () => clearInterval(interval);
  }, [isLive, fetchLivePunches]);

  // Inspector drawer UX: Escape closes it and the body scroll is locked while open.
  useEffect(() => {
    if (!selectedPunch) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedPunch(null);
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [selectedPunch]);

  const { refresh: refreshEntitlements } = useEntitlements();

  // Load the terminal list when the Simulate dialog opens.
  useEffect(() => {
    if (!isSimulateOpen) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/devices', { cache: 'no-store' });
        if (!res.ok) return;
        const rows = (await res.json()) as Array<{
          device_code: string;
          name: string;
          vendor: string;
        }>;
        if (cancelled || !Array.isArray(rows)) return;
        setSimDevices(rows);
        setSimDeviceCode((cur) =>
          cur && rows.some((d) => d.device_code === cur) ? cur : (rows[0]?.device_code ?? ''),
        );
      } catch {
        /* keep the list empty; the server still validates */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isSimulateOpen]);

  const handleSimulateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSimLoading(true);
    try {
      const res = await fetch('/api/punches/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceCode: simDeviceCode,
          employeeId: simEmployeeId,
          vendorUserId: simVendorUserId,
          punchType: simPunchType,
          verificationType: simVerification,
          cardNo: simCardNo,
        }),
      });

      if (res.ok) {
        setIsSimulateOpen(false);
        fetchLivePunches();
        setSyncFeedback('✔ Simulated punch recorded (source: SIMULATED)');
        setTimeout(() => setSyncFeedback(null), 6000);
      } else {
        // Show the server's reason (e.g. an expired subscription) instead of
        // failing silently; refresh plan state on a plan 403.
        const body = await res.json().catch(() => ({}));
        if (restrictionFromError(body)) void refreshEntitlements();
        setIsSimulateOpen(false);
        setSyncFeedback(`✖ ${body?.error?.message || body?.message || 'Simulation failed.'}`);
        setTimeout(() => setSyncFeedback(null), 8000);
      }
    } catch {
      setSyncFeedback('✖ Network error while simulating a punch.');
      setTimeout(() => setSyncFeedback(null), 8000);
    } finally {
      setSimLoading(false);
    }
  };

  const handleCopyFingerprint = (hash: string) => {
    void copyText(hash);
    setCopiedFingerprint(true);
    setTimeout(() => setCopiedFingerprint(false), 2000);
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400">
              <Radio className="h-5 w-5 animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold tracking-tight text-foreground">
                  Live Biometric Punch Stream
                </h1>
                <Badge
                  variant="outline"
                  className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-xs font-semibold"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-ping mr-1.5" />
                  KAFKA LIVE
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Sub-second normalized event feed streamed directly from Kafka topic{' '}
                <code className="text-xs bg-muted px-1.5 py-0.5 rounded text-foreground font-mono">
                  attendance.normalized.v1
                </code>
              </p>
            </div>
          </div>
        </div>

        {/* Global Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <Can perm="punches.simulate">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsSimulateOpen(true)}
              className="border-border bg-card hover:bg-muted font-medium"
            >
              <Plus className="h-4 w-4 mr-1.5" />
              Simulate Punch
            </Button>
          </Can>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setIsLive(!isLive)}
            className={
              isLive
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 font-medium'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 font-medium'
            }
          >
            {isLive ? (
              <>
                <Pause className="h-4 w-4 mr-1.5" />
                Pause Feed
              </>
            ) : (
              <>
                <Play className="h-4 w-4 mr-1.5" />
                Resume Feed
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Sync Notification Banner */}
      {syncFeedback && (
        <div className="p-3.5 rounded-lg bg-blue-500/10 border border-blue-500/30 text-blue-700 dark:text-blue-300 text-sm flex items-center justify-between animate-in slide-in-from-top-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-blue-500 shrink-0" />
            <span>{syncFeedback}</span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSyncFeedback(null)}
            className="h-6 w-6 p-0 text-muted-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {/* Metrics Row — compact, real live-stream telemetry */}
      {(() => {
        const terminals = new Set(punches.map((p) => p.deviceCode).filter(Boolean)).size;
        const employees = new Set(punches.map((p) => p.employeeId).filter(Boolean)).size;
        return (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile
              title="Stream State"
              value={isLive ? 'LIVE' : 'PAUSED'}
              delta={isLive ? 'realtime' : 'paused'}
              deltaType={isLive ? 'positive' : 'neutral'}
              hint="Kafka feed"
              icon={Radio}
            />
            <StatTile
              title="Events in View"
              value={`${punches.length}`}
              delta="buffered"
              deltaType="neutral"
              hint="recent punches"
              icon={Sparkles}
            />
            <StatTile
              title="Active Terminals"
              value={`${terminals}`}
              delta={terminals > 0 ? 'streaming' : undefined}
              deltaType="positive"
              hint="sending events"
              icon={CheckCircle2}
            />
            <StatTile
              title="Employees Seen"
              value={`${employees}`}
              delta="unique"
              deltaType="positive"
              hint="in this stream"
              icon={FingerprintIcon}
            />
          </div>
        );
      })()}

      {/* Main Stream Table */}
      <Card className="border-border bg-card shadow-xs">
        <CardHeader className="pb-3 border-b border-border/80">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base font-semibold text-foreground">
                Real-Time Ingestion Stream
              </CardTitle>
              <CardDescription className="text-xs text-muted-foreground">
                Normalized punches arriving across all connected terminals in real-time.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-xs font-mono bg-muted/40">
                {isLive ? 'Auto-Refreshing' : 'Paused'}
              </Badge>
              <Badge variant="outline" className="text-xs font-mono">
                {punches.length} events buffered
              </Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="border-border/80 bg-muted/20 text-xs">
                <TableHead className="w-[200px] font-semibold">Employee</TableHead>
                <TableHead className="font-semibold">Department</TableHead>
                <TableHead className="font-semibold">Terminal & Vendor</TableHead>
                <TableHead className="text-center font-semibold">Verification</TableHead>
                <TableHead className="font-semibold">Timestamp</TableHead>
                <TableHead className="text-right font-semibold">Inspect</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={6} className="h-40 text-center text-muted-foreground">
                    <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 opacity-50" />
                    Connecting to real-time normalized stream...
                  </TableCell>
                </TableRow>
              ) : punches.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="h-48 text-center text-muted-foreground">
                    <div className="max-w-md mx-auto space-y-2">
                      <FingerprintIcon className="h-10 w-10 mx-auto text-muted-foreground/40" />
                      <div className="font-semibold text-foreground">No Live Punches Buffered</div>
                      <div className="text-xs text-muted-foreground">
                        Ready for testing! Present your face, card, or fingerprint on a registered
                        terminal, then use <strong>Manual Sync</strong> (Hikvision). Suprema
                        terminals stream live automatically.
                      </div>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                punches.map((p, idx) => (
                  <TableRow
                    key={`${p.id}-${p.fingerprint}-${idx}`}
                    className="border-border/40 hover:bg-muted/30 transition-colors text-sm"
                  >
                    <TableCell>
                      <div className="font-medium text-foreground">{p.employeeName}</div>
                      <div className="text-xs text-muted-foreground font-mono">{p.employeeId}</div>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{p.department}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Badge
                          variant="outline"
                          className={
                            p.vendor === 'HIKVISION'
                              ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30 text-[10px] font-semibold'
                              : p.vendor === 'ZKTECO'
                                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-[10px] font-semibold'
                                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 text-[10px] font-semibold'
                          }
                        >
                          {p.vendor}
                        </Badge>
                        <div>
                          <div className="text-xs font-semibold text-foreground">
                            {p.deviceName}
                          </div>
                          <div className="text-[11px] text-muted-foreground font-mono">
                            {p.deviceCode}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="text-center">
                      <Badge
                        variant="outline"
                        className={
                          p.punchType === 'IN'
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-xs font-bold'
                            : p.punchType === 'OUT'
                              ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 text-xs font-bold'
                              : 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/30 text-xs font-bold'
                        }
                      >
                        {p.punchType}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-center">
                      <Badge variant="outline" className="text-xs bg-muted/40 font-mono">
                        {p.verificationType}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="text-xs text-foreground font-medium">{p.punchTime}</div>
                      <div className="text-[10px] text-muted-foreground font-mono">
                        {p.punchTimeUtc}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setSelectedPunch(p)}
                        className="text-xs text-muted-foreground hover:text-foreground h-8 font-medium"
                      >
                        Inspect
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Normalized Event Inspector Drawer */}
      {selectedPunch && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
            onClick={() => setSelectedPunch(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Normalized punch event inspector"
            className="relative h-full w-full max-w-xl bg-card border-l border-border shadow-2xl flex flex-col animate-in slide-in-from-right-[100%] duration-300 ease-out"
          >
            <div className="p-4 border-b border-border/60 flex items-center justify-between bg-muted/20 shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-semibold text-foreground text-sm">
                    Normalized Punch Event Inspector
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Event ID: <span className="font-mono text-foreground">{selectedPunch.id}</span>{' '}
                    • Partition:{' '}
                    <span className="font-mono text-foreground">{selectedPunch.eventDate}</span>
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedPunch(null)}
                aria-label="Close"
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              <div className="grid grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 rounded-lg bg-muted/20 border border-border/60 space-y-1">
                  <div className="text-muted-foreground font-semibold">EMPLOYEE DETAILS</div>
                  <div className="font-bold text-foreground text-sm">
                    {selectedPunch.employeeName}
                  </div>
                  <div className="text-muted-foreground font-mono">
                    HRMS ID: {selectedPunch.employeeId}
                  </div>
                  <div className="text-muted-foreground">
                    Department: {selectedPunch.department}
                  </div>
                  {selectedPunch.cardNo && (
                    <div className="text-muted-foreground font-mono">
                      Card: {selectedPunch.cardNo}
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-lg bg-muted/20 border border-border/60 space-y-1">
                  <div className="text-muted-foreground font-semibold">TERMINAL HARDWARE</div>
                  <div className="font-bold text-foreground text-sm">
                    {selectedPunch.deviceName}
                  </div>
                  <div className="text-muted-foreground font-mono">
                    Device Code: {selectedPunch.deviceCode}
                  </div>
                  <div className="text-muted-foreground">
                    Vendor: {selectedPunch.vendor} (ISAPI)
                  </div>
                  <div className="text-muted-foreground">Source: {selectedPunch.source}</div>
                </div>
              </div>

              {/* SHA-256 Fingerprint */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-muted-foreground">
                    SHA-256 IDEMPOTENCY FINGERPRINT
                  </span>
                  <button
                    onClick={() => handleCopyFingerprint(selectedPunch.fingerprint)}
                    className="text-primary hover:underline flex items-center gap-1 text-[11px]"
                  >
                    {copiedFingerprint ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedFingerprint ? 'Copied' : 'Copy Hash'}
                  </button>
                </div>
                <div className="p-2.5 rounded-lg bg-background font-mono text-[11px] text-emerald-600 dark:text-emerald-400 break-all border border-emerald-500/20 select-all">
                  {selectedPunch.fingerprint}
                </div>
              </div>

              {/* Kafka Topic Payload Snapshot */}
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-muted-foreground">
                  KAFKA TOPIC PAYLOAD
                </div>
                <pre className="p-3 rounded-lg bg-background text-[11px] font-mono text-muted-foreground overflow-x-auto max-h-48 border border-border">
                  {JSON.stringify(
                    {
                      topic: 'attendance.normalized.v1',
                      eventId: `evt-norm-${selectedPunch.id}`,
                      organizationId: selectedPunch.organizationCode || 'ORG-TECHIVE',
                      employeeId: selectedPunch.employeeId,
                      deviceId: selectedPunch.deviceCode,
                      vendor: selectedPunch.vendor,
                      punchType: selectedPunch.punchType,
                      verificationType: selectedPunch.verificationType,
                      punchTime: selectedPunch.punchTimeUtc,
                      receivedAt: selectedPunch.receivedAt,
                      fingerprint: selectedPunch.fingerprint,
                    },
                    null,
                    2,
                  )}
                </pre>
              </div>
            </div>

            <div className="border-t border-border/60 bg-muted/20 p-3 flex justify-end shrink-0">
              <Button
                variant="default"
                size="sm"
                onClick={() => setSelectedPunch(null)}
                className="text-xs font-semibold"
              >
                Close Inspector
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Simulate Punch Modal */}
      {isSimulateOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-xl shadow-2xl max-w-lg w-full p-6 space-y-5 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <div className="flex items-center gap-2 text-foreground font-semibold">
                <Zap className="h-5 w-5 text-purple-500" />
                <span>Simulate Hardware Punch Event</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsSimulateOpen(false)}
                className="h-8 w-8 p-0 text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <form onSubmit={handleSimulateSubmit} className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">Target Terminal</label>
                  <select
                    value={simDeviceCode}
                    onChange={(e) => setSimDeviceCode(e.target.value)}
                    className="w-full h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground"
                  >
                    {simDevices.length === 0 && (
                      <option value="">No terminals in this workspace</option>
                    )}
                    {simDevices.map((d) => (
                      <option key={d.device_code} value={d.device_code}>
                        {d.device_code} — {d.name} ({d.vendor})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">HRMS External ID</label>
                  <Input
                    value={simEmployeeId}
                    onChange={(e) => setSimEmployeeId(e.target.value)}
                    className="h-9 text-xs"
                    placeholder="EMP-1001"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">Biometric Vendor ID</label>
                  <Input
                    value={simVendorUserId}
                    onChange={(e) => setSimVendorUserId(e.target.value)}
                    className="h-9 text-xs font-mono"
                    placeholder="2"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">Badge Card / Tag</label>
                  <Input
                    value={simCardNo}
                    onChange={(e) => setSimCardNo(e.target.value)}
                    className="h-9 text-xs font-mono"
                    placeholder="18446744073609551873"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">Punch Type</label>
                  <select
                    value={simPunchType}
                    onChange={(e) =>
                      setSimPunchType(e.target.value as 'IN' | 'OUT' | 'BREAK_OUT' | 'BREAK_IN')
                    }
                    className="w-full h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground"
                  >
                    <option value="IN">IN (Check In)</option>
                    <option value="OUT">OUT (Check Out)</option>
                    <option value="BREAK_OUT">BREAK OUT</option>
                    <option value="BREAK_IN">BREAK IN</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-muted-foreground">Verification Mode</label>
                  <select
                    value={simVerification}
                    onChange={(e) =>
                      setSimVerification(e.target.value as 'FACE' | 'FINGERPRINT' | 'CARD' | 'PIN')
                    }
                    className="w-full h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground"
                  >
                    <option value="FACE">FACE (Facial Recognition)</option>
                    <option value="FINGERPRINT">FINGERPRINT</option>
                    <option value="CARD">CARD (RFID / Mifare)</option>
                    <option value="PIN">PIN</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-border/60">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsSimulateOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={simLoading || simDevices.length === 0}
                  className="font-semibold"
                >
                  {simLoading ? 'Injecting...' : 'Inject Real-Time Punch'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
