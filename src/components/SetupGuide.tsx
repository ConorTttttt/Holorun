import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, Globe, Lock, X } from 'lucide-react';
import { useApp } from '../repositories/AppContext';
import { PrivacyZonesManager } from './PrivacyZonesManager';

const STEPS = ['What gets shared', 'Protect your home', 'Before you publish'] as const;

type ZoneState = 'loading' | 'none' | 'active' | 'unavailable';

const BODY = 'text-sm leading-relaxed text-[#475569] dark:text-[#94A3B8]';
const CARD =
  'rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4';
const HEADING = 'flex items-center gap-2 text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]';
const LIST = 'mt-2 list-disc space-y-1.5 pl-5 text-sm text-[#475569] dark:text-[#94A3B8]';
const SECONDARY =
  'inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-4 py-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] cursor-pointer';

function SharingStep() {
  return (
    <div className="space-y-4">
      <p className={BODY}>
        TrailMesh has no central server. What you share is copied to other people’s devices, and
        anyone can join the network and read it.
      </p>
      <div className={CARD}>
        <h3 className={HEADING}>
          <Globe className="h-4 w-4 text-[#FF6B35]" aria-hidden="true" />
          Everyone can see
        </h3>
        <ul className={LIST}>
          <li>Your profile: display name, bio, location and favourite sports.</li>
          <li>
            Activities you publish: title, description, sport, start time, totals, device name, and
            the route and elevation outside your privacy zones.
          </li>
          <li>Your comments, kudos, follows and clubs.</li>
        </ul>
      </div>
      <div className={CARD}>
        <h3 className={HEADING}>
          <Lock className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
          Stays with you
        </h3>
        <ul className={LIST}>
          <li>Full GPS tracks and second-by-second heart rate, power and cadence.</li>
          <li>Where your privacy zones are.</li>
          <li>
            The contents of private activities. New activities start as private. Others can still
            see that you logged something, and when.
          </li>
        </ul>
      </div>
      <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
        Want fewer people to see you? In Profile &amp; Settings you can make your profile private and
        approve who follows you. Then you can share activities with only those followers. Sharing
        with only a club isn’t available yet, so activities set that way stay private.
      </p>
    </div>
  );
}

function ZonesStep() {
  return (
    <div className="space-y-4">
      <p className={BODY}>
        Most routes start and finish at home. A privacy zone cuts the part of a route near a place
        out of anything you publish. Add one for home, and for work or anywhere else you don’t want
        to give away. Set each one to your own location, because the form starts on an example
        place.
      </p>
      <PrivacyZonesManager />
      <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
        A published activity still shows its full distance and time, including the hidden part. You
        can change your zones later in Profile &amp; Settings.
      </p>
    </div>
  );
}

function PublishingStep({ zones }: { zones: ZoneState }) {
  return (
    <div className="space-y-4">
      {zones === 'none' && (
        <p
          data-testid="setup-guide-no-zone-warning"
          className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          You have no active privacy zone. If you publish a route from your front door, it will show
          where you live.
        </p>
      )}
      <ul className={`${CARD} list-none space-y-3 text-sm text-[#475569] dark:text-[#94A3B8]`}>
        <li>
          <strong className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            You always confirm first.
          </strong>{' '}
          Before an activity goes public, you see whether the route and your average heart rate,
          power and cadence are included, and how much your zones removed.
        </li>
        <li>
          <strong className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            You can leave the map out.
          </strong>{' '}
          Save the activity as private, choose “Hide map completely” on its Privacy tab, then make it
          public.
        </li>
        <li>
          <strong className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Publishing can’t be fully undone.
          </strong>{' '}
          Deleting an activity or making it private removes it from feeds, but can’t erase copies
          other people already have.
        </li>
        <li>
          <strong className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Set your zones before you publish.
          </strong>{' '}
          A zone you add later can’t hide a route that people already have.
        </li>
      </ul>
    </div>
  );
}

/**
 * First-time setup (Network Mode): what is shared, privacy zones, and what publishing means.
 * It covers the app until this identity finishes it, so nothing, including the public profile,
 * can be shared before it has been seen.
 */
export function SetupGuide() {
  const { setupGuide } = useApp();
  if (setupGuide === 'closed') return null;
  // Remounted per mode so it always starts at the first step.
  return <SetupGuideDialog key={setupGuide} required={setupGuide === 'required'} />;
}

function SetupGuideDialog({ required }: { required: boolean }) {
  const { repository, dataVersion, finishSetupGuide, setBackendMode, navigate, networkProfileMissing } =
    useApp();
  const [step, setStep] = useState(0);
  const [zones, setZones] = useState<ZoneState>('loading');
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    headingRef.current?.focus();
    scrollRef.current?.scrollTo({ top: 0 });
  }, [step]);

  useEffect(() => {
    let cancelled = false;
    repository
      .listPrivacyZones()
      .then((list) => {
        if (!cancelled) setZones(list.some((z) => z.enabled) ? 'active' : 'none');
      })
      .catch(() => {
        // Locked or unreadable: the zone list below says so; make no claim either way.
        if (!cancelled) setZones('unavailable');
      });
    return () => {
      cancelled = true;
    };
  }, [repository, dataVersion]);

  const last = step === STEPS.length - 1;
  const createProfileNext = required && networkProfileMissing;

  const finish = () => {
    finishSetupGuide();
    if (createProfileNext) navigate('settings');
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/65 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-guide-title"
      data-testid="setup-guide"
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !required) finishSetupGuide();
      }}
    >
      <div className="flex max-h-[100dvh] sm:max-h-[90vh] w-full max-w-2xl flex-col rounded-t-2xl sm:rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#E2E8F0] dark:border-[#25313D] px-5 py-4">
          <div>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              Step {step + 1} of {STEPS.length}
            </p>
            <h2
              id="setup-guide-title"
              ref={headingRef}
              tabIndex={-1}
              className="text-lg font-bold text-[#0F172A] dark:text-[#F1F5F9] focus:outline-none"
            >
              {STEPS[step]}
            </h2>
          </div>
          {!required && (
            <button
              type="button"
              onClick={finishSetupGuide}
              aria-label="Close guide"
              className="rounded-lg p-1.5 text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 py-5">
          {step === 0 && <SharingStep />}
          {step === 1 && <ZonesStep />}
          {step === 2 && <PublishingStep zones={zones} />}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] dark:border-[#25313D] px-5 py-4">
          {step > 0 ? (
            <button type="button" onClick={() => setStep(step - 1)} className={SECONDARY}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back
            </button>
          ) : required ? (
            <button type="button" onClick={() => setBackendMode('local_demo')} className={SECONDARY}>
              Use the demo instead
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            data-testid="setup-guide-next"
            onClick={() => (last ? finish() : setStep(step + 1))}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-4 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer"
          >
            {last ? (
              createProfileNext ? 'Finish and create profile' : 'Finish'
            ) : step === 1 && zones === 'none' ? (
              'Continue without a zone'
            ) : (
              <>
                Next
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
