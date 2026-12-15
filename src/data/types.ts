import type { Action as AssistantAction, Answers as FeedbackAnswers, IssueCategory, Prompt as AssistantPrompt, Sentiment, Step as FeedbackStep, Tag as FeedbackTag } from "../../supabase/functions/_shared/assistant";
export type { AssistantAction, AssistantPrompt, FeedbackAnswers, FeedbackStep, FeedbackTag, IssueCategory };

export type ServiceId =
  | "tiling"
  | "cleaning"
  | "maintenance"
  | "plumbing"
  | "electrical"
  | "painting"
  | "carpentry"
  | "air_conditioning"
  | "appliance_repair"
  | "gardening"
  | "moving"
  | "pest_control"
  | "security"
  | "welding"
  | "interior_design"
  | "roofing"
  | "handyman"
  | "laundry"
  | "beauty"
  | "photography";

export type Role = "customer" | "worker" | "admin";

export type VerificationStatus = "not_submitted" | "pending" | "verified" | "rejected";

export type IdentityDocKind = "ghana_card" | "passport" | "drivers_license" | "voter_id" | "nia_slip";

export type VerificationTier = "ghana_card" | "id" | "vetted";

export type CredentialKind = "energy_commission" | "nvti_cotvet" | "business_reg" | "liability_insurance" | "trade_cert";

export interface ProCredential {
  id: string;
  kind: CredentialKind;
  title: string;
  issuer?: string;
  reference?: string;
  photo?: string;
  status: "pending" | "verified" | "rejected";
  submittedAt?: string;
  verifiedAt?: string;
  note?: string;
}

export type ReviewTag = "on_time" | "careful" | "clean_finish" | "fair_price" | "great_comms" | "would_rebook";

export type MomoNetwork = "mtn" | "telecel" | "airteltigo";

export type PayoutAccount =
  | { type: "momo"; network: MomoNetwork; number: string; name: string }
  | { type: "bank"; bank: string; number: string; name: string };

/** Placeholder for an uploaded photo. `src` is a data URL when the user uploaded one. */
export interface Photo {
  id: string;
  caption: string;
  pattern?: TilePattern;
  src?: string;
}

export type TilePattern = "herringbone" | "checker" | "subway" | "hex" | "terrazzo" | "grid" | "pipes";

export interface Customer {
  id: string;
  name: string;
  phone: string;
  area: string;
  joinedAt: string;
  location?: { lat: number; lng: number; area?: string; updatedAt?: string };
  /** Profile photo: a data URL in the prototype, a signed URL to the private bucket live. */
  avatar?: string;
  /** Prototype accounts only. Live accounts keep their email with Supabase Auth. */
  email?: string;
  /** Live: bookings this customer finished (confirmed or closed), for their recognition tier. The prototype counts its own jobs. */
  completedBookings?: number;
}

export interface Worker {
  id: string;
  name: string;
  phone: string;
  email?: string;
  services: ServiceId[];
  baseArea: string;
  areas: string[];
  serviceRadiusKm?: number;
  /** Coarsened neighbourhood-level service coordinates (never exact live GPS). */
  serviceCenter?: { lat: number; lng: number };
  /** Profile picture URL or portrait data URL for circular map markers and profile cards. */
  avatar?: string;
  /** Whether the worker shares their live service location on the customer discovery map. */
  locationSharing?: boolean;
  /** Whether the worker is currently online and available for immediate service requests. */
  availableNow?: boolean;
  bio: string;
  pricing: { mode: "fixed" | "quote"; from: number; to: number; unit: string };
  availability: {
    days: number[];
    note: string;
    /** The pro's own "available now" switch. Off hides them from instant requests. */
    online?: boolean;
    /** Daily working hours in Accra time (24h "HH:MM"). Absent means any time on a working day. */
    hours?: { start: string; end: string };
    locationSharing?: boolean;
    avatar?: string;
    updatedAt?: string;
    liveOffset?: { dLat: number; dLng: number };
  };
  /** Median minutes to first reply over recent requests (live: computed by the server). */
  replyStats?: { medianMins: number; count: number };
  verification: VerificationStatus;
  verificationNote?: string;
  /** Safe public summary of how this verified worker was checked (never leaks document numbers). */
  verificationTier?: VerificationTier;
  ghanaCard?: {
    number: string;
    submittedAt: string;
    frontPhoto?: string;
    selfie?: string;
    provider?: "persona" | "didit" | "manual";
    personaInquiryId?: string;
    personaStatus?: string;
    /** Left on pros Didit verified before Siesie moved to Persona. */
    diditSessionId?: string;
    diditStatus?: string;
    docKind?: IdentityDocKind;
    documentType?: string;
    momoNameConfirmed?: boolean;
    guarantorName?: string;
    guarantorPhone?: string;
    verifiedAt?: string;
    verifiedName?: string;
    verifiedByAdminId?: string;
    manualOverride?: boolean;
  };
  /** Optional trade licenses, business registration, or liability insurance (public sees verified only). */
  credentials?: ProCredential[];
  payout: PayoutAccount;
  portfolio: Photo[];
  joinedAt: string;
  yearsExperience: number;
  rating?: number | null;
  reviewCount?: number;
  jobsDone?: number;
  /** Unique referral code for inviting other workers (PRO-XXXXXX). Visible to the worker and admins. */
  referralCode?: string;
  /** Worker who referred this worker at sign-up. */
  referredByWorkerId?: string | null;
  /** Number of workers who signed up using this worker's referral link (live: computed by server). */
  referralCount?: number;
  /** Workers who signed up with this worker's referral link (live: computed by server). */
  referredWorkers?: ReferredWorkerSummary[];
}

export interface ReferredWorkerSummary {
  id: string;
  name: string;
  joinedAt: string;
  verification: VerificationStatus;
}

export interface Admin {
  id: string;
  name: string;
  phone: string;
}

export type JobStatus =
  | "requested" // customer asked, worker has not answered
  | "quoted" // worker accepted with a price and date; customer pays to confirm
  | "declined" // worker declined the request
  | "cancelled" // customer withdrew before paying
  | "in_progress" // paid, funds held
  | "completed" // worker marked it done; customer inspection window is open
  | "confirmed" // customer confirmed (or window lapsed); payout queued for admin release
  | "disputed" // customer raised a dispute; funds frozen
  | "closed"; // money has left the platform: released, refunded, or split

export type EscrowState = "unpaid" | "held" | "disputed" | "released" | "refunded" | "split";

export interface JobEvent {
  at: string;
  by: Role | "system";
  text: string;
}

export interface Payment {
  reference: string;
  amount: number;
  channel: "momo" | "card";
  network?: MomoNetwork;
  payer: string; // masked phone or card
  paidAt: string;
}

export interface Payout {
  reference: string;
  gross: number;
  commission: number;
  net: number;
  destination: string;
  /** Live payouts pass through "sending" while Paystack works on the transfer, or "failed" until an admin retries. */
  status: "queued" | "sending" | "sent" | "failed";
  queuedAt: string;
  sentAt?: string;
  failure?: string;
  /** Sent by an admin outside Paystack; `reference` is their MoMo or bank transaction ID. */
  manual?: boolean;
}

export interface Refund {
  reference: string;
  amount: number;
  destination: string;
  at: string;
  /** Paystack's refund progress. Test-mode refunds have none. */
  status?: "pending" | "processing" | "processed" | "failed" | "check";
}

export interface Dispute {
  reason: DisputeReason;
  details: string;
  evidence: Photo[];
  openedAt: string;
  workerResponse?: { text: string; evidence: Photo[]; at: string };
  resolution?: {
    outcome: "release" | "refund" | "split";
    toWorker: number;
    toCustomer: number;
    note: string;
    at: string;
  };
}

export type DisputeReason = "unfinished" | "poor_quality" | "damage" | "no_show" | "other";

export interface Review {
  rating: number;
  text: string;
  tags?: ReviewTag[];
  photos?: Photo[];
  at: string;
}

export type BookingFrequency = "once" | "daily" | "weekly" | "biweekly" | "monthly";

export interface RecurringVisitLog {
  id: string;
  date: string;
  note: string;
  at: string;
  byWorkerId: string;
}

export interface RecurringSchedule {
  frequency: BookingFrequency;
  /** Days of week (0 = Sun .. 6 = Sat) for daily or weekly maintenance schedules. */
  daysOfWeek: number[];
  /** Number of visits included in each weekly/monthly escrow cycle (e.g. 5 for Mon–Fri daily maintenance). */
  visitsPerCycle: number;
  /** Current escrow billing cycle (1, 2, 3…). */
  cycleNumber: number;
  /** Visits logged by the worker during the current escrow cycle. */
  completedVisits: RecurringVisitLog[];
  /** ISO dates skipped by the customer (credit automatically rolls over to the next visit). */
  skippedDates: string[];
  /** Whether Siesie may dispatch a verified backup pro within 2 km if the primary pro is unavailable on a scheduled day. */
  autoBackupPro: boolean;
  /** Whether the recurring plan is currently paused while the customer is away. */
  paused?: boolean;
}

export interface Job {
  id: string;
  customerId: string;
  workerId: string;
  service: ServiceId;
  title: string;
  scope: string;
  address: string;
  area: string;
  location?: { lat: number; lng: number; area?: string };
  preferredDate: string;
  photos: Photo[];
  status: JobStatus;
  quote?: { amount: number; date: string; note: string; at: string; commissionPct?: number; originalAmount?: number; loyaltySavingsCedis?: number };
  declineReason?: string;
  payment?: Payment;
  /** 4-digit check-in PIN shown to the customer after payment to confirm objective on-site arrival. */
  arrivalPin?: string;
  /** Timestamp when the worker verified the arrival PIN on site. */
  checkedInAt?: string;
  completedAt?: string;
  completionNote?: string;
  completionPhotos?: Photo[];
  confirmBy?: string;
  confirmedAt?: string;
  autoConfirmed?: boolean;
  dispute?: Dispute;
  payout?: Payout;
  refund?: Refund;
  customerReview?: Review; // customer rating the worker
  workerReview?: Review; // worker rating the customer
  /** Optional recurring or daily maintenance schedule (weekly escrow tranches + daily visit stamps). */
  schedule?: RecurringSchedule;
  /** Time-to-First-Quote protection: share with up to 2 verified backup pros nearby if no reply in 30 mins. */
  autoBackupMatch?: boolean;
  /** When the current pro received the request (set on every hand-off; falls back to createdAt). */
  assignedAt?: string;
  /** Pros who already had this request and passed on it by not replying. Never routed to again. */
  triedWorkerIds?: string[];
  /** How many times the request was handed on automatically (at most 2). */
  autoRoutes?: number;
  /** Set when no other available pro could take the request; routing stops. */
  routingDone?: boolean;
  /** Set when booked through "Book again" or a repeat loyalty flow. */
  repeatBooking?: boolean;
  createdAt: string;
  events: JobEvent[];
}

export interface Settings {
  commissionPct: number;
  confirmWindowHours: number;
  /** Live only. "manual": admins send payouts themselves (Paystack Starter accounts can't send Transfers). */
  payoutMode?: "manual" | "paystack";
}

export interface Session {
  role: Role;
  userId: string;
  /** Live: whether this account may use the app while Siesie is in waitlist mode (admins and early access). */
  access?: boolean;
}

export interface Notice {
  id: string;
  to: string; // user id
  text: string;
  jobId?: string;
  /** Set on missed calls: the notice opens this conversation to call back. */
  conversationId?: string;
  /** Anywhere else in the app the notice should open (the Siesie thread, the insights page). */
  link?: string;
  at: string;
  read: boolean;
}

/** Siesie Assistant's check-in about one booking, from the moment the pro marks it done. The customer and admins see it; pros never do. */
export interface Feedback {
  id: string;
  jobId: string;
  customerId: string;
  workerId: string;
  /** One conversation at a time: the next waits as "queued" until the open one is done. */
  status: "queued" | "open" | "done";
  step: FeedbackStep;
  rating?: number;
  answers: FeedbackAnswers;
  sentiment?: Sentiment;
  createdAt: string;
  updatedAt: string;
}

/** A problem the assistant passed to the support team. */
export interface SupportCase {
  id: string;
  reference: string;
  customerId: string;
  workerId?: string;
  jobId?: string;
  feedbackId?: string;
  category: IssueCategory;
  summary: string;
  urgency: "normal" | "high";
  status: "open" | "resolved";
  resolution?: string;
  resolvedAt?: string;
  createdAt: string;
}

/** A line in a customer's Siesie thread. An assistant question carries the prompt to answer it with. */
export interface AssistantMessage {
  id: string;
  sequence: number;
  /** Prototype only: whose thread it is. Live threads are fetched per customer. */
  customerId?: string;
  /** Set on messages about a booking's check-in; absent on payment questions and free text. */
  feedbackId?: string;
  sender: "assistant" | "customer";
  body: string;
  prompt?: AssistantPrompt;
  readAt?: string;
  createdAt: string;
}

/** A pro the customer saved to My Trusted Pros. */
export interface SavedPro { customerId?: string; workerId: string; createdAt: string }
/** Something at home that needs doing, noted down before it becomes a booking. */
export interface HomeTodo { id: string; customerId?: string; title: string; service?: ServiceId; status: "open" | "done"; createdAt: string; doneAt?: string }
export type Cadence = "2w" | "1m" | "3m";
/** Home Care Schedule: a reminder to book a service again, delivered in the Siesie thread when due. */
export interface CareReminder { id: string; customerId?: string; service: ServiceId; workerId?: string; jobId?: string; cadence: Cadence; nextDue: string; createdAt: string }

/** Public review summary included in live snapshots for visitors who haven't booked the pro yet. */
export interface PublicReview {
  workerId: string;
  rating: number;
  text?: string;
  tags?: ReviewTag[];
  at: string;
  service?: ServiceId;
  name?: string;
}

export interface Db {
  version: number;
  /** Live: the operating mode the server reported with this snapshot. */
  mode?: "waitlist" | "live";
  customers: Customer[];
  workers: Worker[];
  admins: Admin[];
  jobs: Job[];
  notices: Notice[];
  settings: Settings;
  session: Session | null;
  /** Live public reviews for verified workers. */
  reviews?: PublicReview[];
  /** The customer's own (or, for admins, everyone's) feedback and support cases. */
  feedback?: Feedback[];
  supportCases?: SupportCase[];
  /** Prototype only: the Siesie thread. Live accounts fetch it with siesie_assistant('thread'). */
  assistant?: AssistantMessage[];
  /** The signed-in customer's own (live); every demo customer's, tagged with customerId (prototype). */
  savedPros?: SavedPro[];
  todos?: HomeTodo[];
  reminders?: CareReminder[];
}
