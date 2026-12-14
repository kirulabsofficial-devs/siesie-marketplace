import { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  ArrowRightIcon,
  ArrowSquareOutIcon,
  CheckIcon,
  CopyIcon,
  DownloadSimpleIcon,
  LockSimpleIcon,
  QrCodeIcon,
  ShareNetworkIcon,
} from "@phosphor-icons/react";
import type { Worker } from "../data/types";
import { SERVICES } from "../config";
import { useDb } from "../data/store";
import { ago, firstName } from "../lib/format";
import { downloadStorefrontQrCard, generateQrSvg } from "../lib/qr";
import {
  getWorkerReferralStatus,
  workerInviteWhatsAppUrl,
  workerStorefrontWhatsAppUrl,
} from "../lib/workerReferrals";
import { cn } from "../lib/cn";
import { Button, LinkButton, Tile } from "./ui";
import { useToast } from "./Toast";

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function verificationLabel(status: Worker["verification"]): string {
  if (status === "verified") return "Verified";
  if (status === "pending") return "Verifying";
  if (status === "rejected") return "Action needed";
  return "Signed up";
}

export function WorkerReferralCard({ worker, className }: { worker: Worker; className?: string }) {
  const db = useDb((d) => d);
  const toast = useToast();
  const status = getWorkerReferralStatus(worker, db);
  const [qrSvg, setQrSvg] = useState<string>("");
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copiedStorefront, setCopiedStorefront] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [showAllReferred, setShowAllReferred] = useState(false);

  const primaryService = worker.services[0] ? SERVICES[worker.services[0]].label : "Home services";

  useEffect(() => {
    if (!status.unlocked) {
      setQrSvg("");
      return;
    }
    let active = true;
    void generateQrSvg(status.storefrontUrl)
      .then((svg) => {
        if (active) setQrSvg(svg);
      })
      .catch(() => {
        if (active) setQrSvg("");
      });
    return () => {
      active = false;
    };
  }, [status.unlocked, status.storefrontUrl]);

  async function handleCopyInvite() {
    const ok = await copyText(status.inviteUrl);
    if (ok) {
      setCopiedInvite(true);
      toast("Worker invite link copied.");
      window.setTimeout(() => setCopiedInvite(false), 2000);
    } else {
      toast("Copy failed. Select and copy the link manually.", "error");
    }
  }

  async function handleCopyStorefront() {
    const ok = await copyText(status.storefrontUrl);
    if (ok) {
      setCopiedStorefront(true);
      toast("Storefront link copied.");
      window.setTimeout(() => setCopiedStorefront(false), 2000);
    } else {
      toast("Copy failed. Select and copy the link manually.", "error");
    }
  }

  async function handleDownloadQr() {
    if (downloading) return;
    setDownloading(true);
    try {
      await downloadStorefrontQrCard({
        url: status.storefrontUrl,
        workerName: worker.name,
        serviceLabel: primaryService,
        baseArea: worker.baseArea,
      });
      toast("Storefront QR card downloaded.");
    } catch {
      toast("Could not generate QR card image.", "error");
    } finally {
      setDownloading(false);
    }
  }

  const visibleReferred = showAllReferred ? status.referredWorkers : status.referredWorkers.slice(0, 3);

  return (
    <Tile id="storefront-qr" flat className={cn("p-5 sm:p-7", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-ink">Storefront QR &amp; referrals</h2>
          <p className="mt-1 text-sm text-ink-soft">
            {status.unlocked
              ? "Your personal Storefront QR code is active. Share it with customers outside Siesie."
              : `Refer ${status.target} workers to sign up and unlock your personal Storefront QR code and direct link.`}
          </p>
        </div>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold",
            status.unlocked
              ? "border-brand-edge bg-brand-wash text-brand"
              : "border-line bg-tile-dim text-ink-mid",
          )}
        >
          <span
            aria-hidden
            className={cn("size-1.5 rounded-full", status.unlocked ? "bg-celadon" : "bg-ink-faint")}
          />
          {status.unlocked ? "QR unlocked" : `${status.count}/${status.target} referred`}
        </span>
      </div>

      {/* 3-step referral progress */}
      <div className="mt-4">
        <div className="grid grid-cols-3 gap-2" aria-label={`Worker referral progress: ${Math.min(status.count, status.target)} of ${status.target}`}>
          {[0, 1, 2].map((step) => {
            const filled = status.count > step;
            return (
              <span
                key={step}
                className={cn(
                  "h-1.5 rounded-full transition-colors",
                  filled ? "bg-brand-fill" : "bg-grout",
                )}
              />
            );
          })}
        </div>
        <p className="mt-2 text-xs text-ink-soft">
          {status.unlocked
            ? `${status.count} ${status.count === 1 ? "worker" : "workers"} signed up with your invite.`
            : `${status.remaining} more ${status.remaining === 1 ? "worker" : "workers"} to unlock your Storefront QR code.`}
        </p>
      </div>

      <div className="mt-6 grid gap-5 border-t border-line pt-5 md:grid-cols-[minmax(0,15.5rem)_minmax(0,1fr)] md:items-start">
        {/* Left column: Storefront QR code (unlocked vs locked) */}
        <div className="rounded-xl border border-line bg-tile-dim p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-ink-soft">Storefront QR</span>
            {!status.unlocked && <LockSimpleIcon className="size-4 text-ink-faint" aria-hidden />}
          </div>

          {status.unlocked ? (
            <div className="mt-3 flex flex-col items-center">
              <div
                className="flex aspect-square w-full max-w-[12.5rem] items-center justify-center rounded-xl border border-line bg-white p-2.5"
                aria-label={`QR code for ${worker.name}'s Siesie storefront`}
              >
                {qrSvg ? (
                  <div
                    className="size-full [&>svg]:size-full"
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                ) : (
                  <QrCodeIcon className="size-16 text-ink-faint" aria-hidden />
                )}
              </div>

              <p className="mt-3 w-full truncate rounded-lg border border-line bg-tile px-2.5 py-1.5 text-center font-mono text-[11px] text-ink-soft">
                {status.storefrontUrl.replace(/^https?:\/\//i, "")}
              </p>

              <div className="mt-3 flex w-full flex-col gap-2">
                <Button
                  type="button"
                  size="sm"
                  busy={downloading}
                  onClick={handleDownloadQr}
                  className="w-full justify-center"
                >
                  <DownloadSimpleIcon className="size-4" aria-hidden />
                  Download QR card
                </Button>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleCopyStorefront}
                    className="justify-center"
                  >
                    {copiedStorefront ? <CheckIcon className="size-3.5" aria-hidden /> : <CopyIcon className="size-3.5" aria-hidden />}
                    {copiedStorefront ? "Copied" : "Copy link"}
                  </Button>
                  <a
                    href={workerStorefrontWhatsAppUrl(worker, primaryService)}
                    target="_blank"
                    rel="noreferrer"
                    className="press inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-tile px-4 text-sm font-bold text-ink hover:border-brand-edge hover:bg-brand-wash/40"
                  >
                    <ShareNetworkIcon className="size-3.5" aria-hidden />
                    WhatsApp
                  </a>
                </div>
                {worker.verification === "verified" ? (
                  <Link
                    to={`/workers/${worker.id}`}
                    className="mt-0.5 inline-flex items-center justify-center gap-1 text-xs font-bold text-brand hover:underline"
                  >
                    Open storefront
                    <ArrowSquareOutIcon className="size-3.5" aria-hidden />
                  </Link>
                ) : (
                  <p className="mt-1 text-center text-[11px] leading-snug text-ink-soft">
                    Customers can open this link once your ID check is approved.
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="mt-3 flex flex-col items-center text-center">
              <div
                aria-hidden
                className="relative flex aspect-square w-full max-w-[11.5rem] flex-col items-center justify-center rounded-xl border border-dashed border-grout-deep bg-tile p-4"
              >
                <QrCodeIcon className="size-16 text-ink-faint/40" />
                <span className="mt-2 inline-flex items-center gap-1 rounded-full border border-line bg-tile-dim px-2.5 py-1 text-[11px] font-bold text-ink-soft">
                  <LockSimpleIcon className="size-3" />
                  Locked
                </span>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-ink-soft">
                Unlocks after {status.remaining} more worker {status.remaining === 1 ? "sign-up" : "sign-ups"}. Print it on flyers or share on WhatsApp.
              </p>
            </div>
          )}
        </div>

        {/* Right column: Worker invite link & referred workers list */}
        <div className="flex min-w-0 flex-col gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">Invite other workers</p>
            <p className="mt-1 text-sm text-ink-mid">
              Share your link or code with plumbers, cleaners, electricians, or tilers you trust.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-tile-dim px-3.5 py-2.5">
              <div className="min-w-0 flex-1">
                <span className="block text-[11px] font-semibold uppercase tracking-wide text-ink-soft">Your code</span>
                <span className="figure block text-base font-extrabold tracking-wide text-ink">{status.code}</span>
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={handleCopyInvite}>
                {copiedInvite ? <CheckIcon className="size-3.5" aria-hidden /> : <CopyIcon className="size-3.5" aria-hidden />}
                {copiedInvite ? "Copied" : "Copy link"}
              </Button>
              <a
                href={workerInviteWhatsAppUrl(worker)}
                target="_blank"
                rel="noreferrer"
                className="press inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-brand-edge bg-brand-wash px-4 text-sm font-bold text-brand hover:bg-brand-edge/60"
              >
                <ShareNetworkIcon className="size-3.5" aria-hidden />
                Share on WhatsApp
              </a>
            </div>
          </div>

          <div className="border-t border-line pt-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">
                Workers you referred ({status.count})
              </p>
              {status.referredWorkers.length > 3 && (
                <button
                  type="button"
                  onClick={() => setShowAllReferred((v) => !v)}
                  className="text-xs font-bold text-brand hover:underline"
                >
                  {showAllReferred ? "Show less" : `Show all (${status.referredWorkers.length})`}
                </button>
              )}
            </div>

            {status.referredWorkers.length === 0 ? (
              <p className="mt-2 text-sm text-ink-soft">
                No sign-ups yet. Each worker who registers through your link counts toward the {status.target} needed.
              </p>
            ) : (
              <ul className="mt-2.5 divide-y divide-line rounded-xl border border-line bg-tile">
                {visibleReferred.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm">
                    <div className="min-w-0">
                      <span className="block truncate font-semibold text-ink">{firstName(item.name)}</span>
                      <span className="block text-xs text-ink-soft">Joined {ago(item.joinedAt)}</span>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold",
                        item.verification === "verified"
                          ? "bg-brand-wash text-brand"
                          : "bg-grout text-ink-soft",
                      )}
                    >
                      {verificationLabel(item.verification)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </Tile>
  );
}

/** Compact referral & QR shortcut shown on the worker's Requests home page. */
export function WorkerReferralStrip({ worker, className }: { worker: Worker; className?: string }) {
  const db = useDb((d) => d);
  const toast = useToast();
  const status = getWorkerReferralStatus(worker, db);
  const [copied, setCopied] = useState(false);

  async function copyQuickLink() {
    const targetUrl = status.unlocked ? status.storefrontUrl : status.inviteUrl;
    const ok = await copyText(targetUrl);
    if (ok) {
      setCopied(true);
      toast(status.unlocked ? "Storefront link copied." : "Worker invite link copied.");
      window.setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <Tile flat className={cn("mt-4 p-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-xl border",
              status.unlocked
                ? "border-brand-edge bg-brand-wash text-brand"
                : "border-line bg-tile-dim text-ink-mid",
            )}
          >
            <QrCodeIcon className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-bold text-ink">
              {status.unlocked
                ? "Personal Storefront QR ready"
                : `Storefront QR · ${status.count}/${status.target} workers referred`}
            </p>
            <p className="mt-0.5 text-xs text-ink-soft">
              {status.unlocked
                ? "Share your QR code and direct link with customers outside Siesie."
                : `Refer ${status.remaining} more ${status.remaining === 1 ? "worker" : "workers"} to unlock your personal Storefront QR code.`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={copyQuickLink}>
            {copied ? <CheckIcon className="size-3.5" aria-hidden /> : <CopyIcon className="size-3.5" aria-hidden />}
            {copied ? "Copied" : status.unlocked ? "Copy link" : "Copy invite"}
          </Button>
          <LinkButton size="sm" variant={status.unlocked ? "primary" : "secondary"} to="/work/profile#storefront-qr">
            {status.unlocked ? "View QR code" : "Invite workers"}
            <ArrowRightIcon className="size-3.5" aria-hidden />
          </LinkButton>
        </div>
      </div>
    </Tile>
  );
}
