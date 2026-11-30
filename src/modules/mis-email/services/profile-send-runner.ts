import { loadDigestRecipientById } from '@/modules/mis-email/services/recipients';
import { sendMisEmailComposeBatch } from '@/modules/mis-email/services/compose-digest';
import type { MisEmailIntroPreset } from '@/modules/mis-email/services/email-template';
import type { MisEmailPreferences } from '@/modules/mis-email/services/preferences';
import { updateMisEmailSendJob } from '@/modules/mis-email/services/send-jobs';
import { toUserFacingError } from '@/lib/utils/user-facing-errors';

export type ProfileMisEmailSendPayload = {
  jobId: string;
  userId: string;
  preferences?: MisEmailPreferences;
  sendTo?: string[];
  sendCc?: string[];
  displayName?: string;
  introPreset?: MisEmailIntroPreset;
};

/** Compose + send one Profile MIS job; always leaves the job succeeded or failed. */
export async function runProfileMisEmailSendJob(
  payload: ProfileMisEmailSendPayload
): Promise<void> {
  const started = Date.now();
  const jobId = payload.jobId.trim();
  if (!jobId) throw new Error('jobId is required');

  await updateMisEmailSendJob(jobId, {
    status: 'running',
    message: 'Building reports and sending email…',
  });

  try {
    const recipient = await loadDigestRecipientById(payload.userId);
    if (!recipient) {
      throw new Error(`Recipient not found: ${payload.userId}`);
    }

    const results = await sendMisEmailComposeBatch(recipient, {
      preferences: payload.preferences,
      sendTo: payload.sendTo,
      sendCc: payload.sendCc,
      displayName: payload.displayName?.trim() || recipient.name,
      introPreset: payload.introPreset,
    });

    const durationMs = Date.now() - started;
    const timing = results[0]?.timing;
    const sent = results.map(({ timing: _t, ...rest }) => {
      void _t;
      return rest;
    });
    const summary = sent.map((item) => item.sentTo).join(', ');

    console.log(
      `[mis-email/profile-send] job ${jobId} completed in ${durationMs}ms · recipients=${results.length}`
    );

    await updateMisEmailSendJob(jobId, {
      status: 'succeeded',
      message: `Sent to ${summary}`,
      sent,
      durationMs,
      timing,
    });
  } catch (err: unknown) {
    console.error(`[mis-email/profile-send] job ${jobId}`, err);
    await updateMisEmailSendJob(jobId, {
      status: 'failed',
      message: toUserFacingError(err) || 'Failed to send MIS email',
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - started,
    });
    throw err;
  }
}
