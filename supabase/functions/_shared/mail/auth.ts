/*
 * Sign-up and password-reset emails, sent by Supabase Auth through Resend's SMTP.
 * Supabase fills in the Go template fields ({{ .ConfirmationURL }}, {{ .Data.name }})
 * when it sends. scripts/build-auth-emails.mjs writes these to supabase/templates/
 * for pasting into Authentication → Emails → Templates.
 */
import { renderHtml, type Brand, type EmailContent } from "./layout.ts";

const LINK = "{{ .ConfirmationURL }}";
const GREETING = "{{ if .Data.name }}Hi {{ .Data.name }},{{ else }}Hello,{{ end }}";

const templates: { id: string; supabase: string; content: EmailContent }[] = [
  {
    id: "confirm-signup",
    supabase: "Confirm signup",
    content: {
      subject: "Confirm your email for Siesie",
      preheader: "One tap to finish setting up your Siesie account.",
      category: "account",
      title: "Confirm your email",
      greeting: GREETING,
      body: ["Tap the button to confirm this address and finish setting up your Siesie account."],
      action: { label: "Confirm email", href: LINK },
      after: ["If the button doesn't work, paste this link into your browser:", [{ a: LINK, href: LINK }]],
      reason: "You're getting this because this address was used to sign up for Siesie. If that wasn't you, ignore this email.",
    },
  },
  {
    id: "reset-password",
    supabase: "Reset password",
    content: {
      subject: "Reset your Siesie password",
      preheader: "Choose a new password for your Siesie account.",
      category: "account",
      title: "Reset your password",
      greeting: GREETING,
      body: ["Someone asked to reset the password for this Siesie account. If it was you, choose a new password below."],
      action: { label: "Choose a new password", href: LINK },
      after: [
        "Didn't ask for this? Ignore this email and your password stays the same.",
        "If the button doesn't work, paste this link into your browser:",
        [{ a: LINK, href: LINK }],
      ],
      reason: "You're getting this because a password reset was requested for this address.",
    },
  },
];

export function authEmails(brand: Brand) {
  return templates.map((t) => ({ id: t.id, supabase: t.supabase, subject: t.content.subject, html: renderHtml(t.content, brand) }));
}
