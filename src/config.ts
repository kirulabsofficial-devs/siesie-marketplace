import type { CredentialKind, DisputeReason, MomoNetwork, ReviewTag, ServiceId } from "./data/types";

/**
 * Working name. "Siesie" is Twi for to fix, to tidy, to put in order, which covers all
 * three service lines. Change it here and in index.html.
 */
export const BRAND = {
  name: "Siesie",
  supportWhatsApp: "+233 59 263 6296",
  supportEmail: "support@siesie.app",
  instagramUrl: "https://www.instagram.com/siesie.app/",
  instagramHandle: "@siesie.app",
};

export const SERVICES: Record<ServiceId, { label: string; worker: string; blurb: string; examples: string[] }> = {
  tiling: {
    label: "Tiling",
    worker: "Tiler",
    blurb: "Flooring, wall tiling, bathrooms, kitchen backsplashes, and re-grouting.",
    examples: ["Bathroom floor and walls", "Kitchen backsplash", "Porch and veranda", "Replace cracked tiles"],
  },
  cleaning: {
    label: "Cleaning",
    worker: "Cleaner",
    blurb: "Residential, commercial, deep cleaning, and post-construction cleaning.",
    examples: ["Post-construction clean", "Move-out deep clean", "Weekly home clean", "Sofa and carpet wash"],
  },
  maintenance: {
    label: "Home maintenance",
    worker: "Handyman",
    blurb: "General repairs, plumbing issues, electrical fixtures, locks, and small home improvements.",
    examples: ["Fix leaking pipe", "Replace sockets and switches", "Hang doors and fix locks", "Ceiling board repair"],
  },
  plumbing: {
    label: "Plumbing",
    worker: "Plumber",
    blurb: "Water systems, pipe installations, drainage, leak repairs, and bathroom fittings.",
    examples: ["Fix leaking taps", "Install water heaters", "Unblock drains", "Install bathroom fixtures"],
  },
  electrical: {
    label: "Electrical services",
    worker: "Electrician",
    blurb: "Residential and commercial electrical installations, troubleshooting, and repairs.",
    examples: ["Install ceiling fans", "Fix faulty wiring", "Install light fixtures", "Repair electrical sockets"],
  },
  painting: {
    label: "Painting",
    worker: "Painter",
    blurb: "Interior and exterior painting, wall preparation, and decorative finishes.",
    examples: ["Paint living room", "Exterior house painting", "Wall repainting", "Decorative wall finishes"],
  },
  carpentry: {
    label: "Carpentry",
    worker: "Carpenter",
    blurb: "Woodwork, furniture repairs, installations, and custom carpentry.",
    examples: ["Build kitchen cabinets", "Repair wardrobes", "Install wooden doors", "Custom shelves"],
  },
  air_conditioning: {
    label: "Air conditioning",
    worker: "AC technician",
    blurb: "Air conditioner installation, servicing, maintenance, and repairs.",
    examples: ["Install split AC", "AC gas refilling", "Clean AC filters", "Repair faulty AC"],
  },
  appliance_repair: {
    label: "Appliance repair",
    worker: "Appliance technician",
    blurb: "Diagnosis, servicing, and repair of household electrical appliances.",
    examples: ["Washing machine repair", "Refrigerator repair", "Fix microwave", "Repair electric cooker"],
  },
  gardening: {
    label: "Gardening and landscaping",
    worker: "Gardener",
    blurb: "Garden maintenance, lawn care, landscaping, and outdoor improvements.",
    examples: ["Lawn mowing", "Trim hedges", "Garden cleanup", "Landscape design"],
  },
  moving: {
    label: "Moving and relocation",
    worker: "Mover",
    blurb: "House moves, office relocation, furniture transportation, and packing.",
    examples: ["Move household items", "Office relocation", "Furniture delivery", "Packing and unpacking"],
  },
  pest_control: {
    label: "Pest control",
    worker: "Pest control technician",
    blurb: "Inspection and treatment for household and commercial pest problems.",
    examples: ["Termite treatment", "Cockroach control", "Bedbug treatment", "Rodent control"],
  },
  security: {
    label: "Security systems",
    worker: "Security technician",
    blurb: "Installation and maintenance of CCTV, alarms, access control, and smart locks.",
    examples: ["Install CCTV cameras", "Set up alarm systems", "Install smart locks", "Repair security cameras"],
  },
  welding: {
    label: "Welding and metalwork",
    worker: "Welder",
    blurb: "Metal fabrication, gates, burglar-proof installations, and metal repairs.",
    examples: ["Fabricate security gates", "Install burglar-proofing", "Repair metal doors", "Build metal railings"],
  },
  interior_design: {
    label: "Interior decoration",
    worker: "Interior decorator",
    blurb: "Interior styling, space planning, furniture arrangement, and home decoration.",
    examples: ["Living room makeover", "Bedroom styling", "Curtain installation", "Office decoration"],
  },
  roofing: {
    label: "Roofing",
    worker: "Roofer",
    blurb: "Roof installation, leak repairs, replacements, and maintenance.",
    examples: ["Fix leaking roof", "Replace roofing sheets", "Install gutters", "Roof inspection"],
  },
  handyman: {
    label: "Furniture assembly and installation",
    worker: "Furniture installer",
    blurb: "Furniture assembly, mounting, fittings, and household installations.",
    examples: ["Assemble wardrobes", "Mount television", "Install curtain rods", "Assemble office furniture"],
  },
  laundry: {
    label: "Laundry and ironing",
    worker: "Laundry specialist",
    blurb: "Clothing washing, ironing, folding, and fabric care.",
    examples: ["Wash and fold clothes", "Iron clothes", "Dry cleaning pickup", "Curtain washing"],
  },
  beauty: {
    label: "Beauty and grooming",
    worker: "Beauty professional",
    blurb: "At-home beauty, grooming, and personal care services.",
    examples: ["Home haircut", "Makeup application", "Manicure and pedicure", "Hair styling", "Facial treatments", "Massage therapy", "Waxing and threading", "Tattoo art and removal"],
  },
  photography: {
    label: "Photography and videography",
    worker: "Photographer / Videographer",
    blurb: "Professional photography and video coverage for personal and business events.",
    examples: ["Wedding photography", "Birthday photoshoot", "Product photography", "Event videography"],
  },
};

export const SERVICE_IDS = Object.keys(SERVICES) as ServiceId[];

export const AREAS = [
  "Adenta",
  "Airport Residential",
  "Dansoman",
  "East Legon",
  "Haatso",
  "Kasoa",
  "Kumasi – Ahodwo",
  "Kumasi – Asokwa",
  "Madina",
  "Osu",
  "Spintex",
  "Tema Comm. 25",
  "Tema Comm. 18",
  "Weija",
  "West Legon",
  "Lapaz",
  "North Kaneshie",
  "Dome",
  "Mile 7",
  "Ashaley Botwe",
  "Ashaiman",
  "Teshie",
  "Nungua",
  "Tantra Hills",
  "East Legon Hills",
  "Airport City",
  "Achimota",
  "Abelemkpe",
  "Abeka",
  "Abossey Okai",
  "Adabraka",
  "Agbogba",
  "Circle",
  "Saint Johns",
  "Labone",
  "North Ridge",
  "Other",
];

export const MOMO_NETWORKS: Record<MomoNetwork, { label: string; prefixes: string[] }> = {
  mtn: { label: "MTN Mobile Money", prefixes: ["024", "054", "055", "059", "025", "053"] },
  telecel: { label: "Telecel Cash", prefixes: ["020", "050"] },
  airteltigo: { label: "AirtelTigo Money", prefixes: ["026", "027", "056", "057"] },
};

export const BANKS = ["GCB Bank", "Ecobank Ghana", "Fidelity Bank", "Stanbic Bank", "Absa Bank Ghana", "CalBank"];

export const DISPUTE_REASONS: Record<DisputeReason, string> = {
  unfinished: "The job isn't finished",
  poor_quality: "The work is poor quality",
  damage: "Something was damaged",
  no_show: "The worker didn't show up",
  other: "Something else",
};

export const REVIEW_TAGS: Record<ReviewTag, string> = {
  on_time: "On time",
  careful: "Careful with items",
  clean_finish: "Spotless finish",
  fair_price: "Fair quote",
  great_comms: "Clear communication",
  would_rebook: "Would book again",
};

export const CREDENTIAL_KINDS: Record<CredentialKind, { label: string; placeholder: string; issuerPlaceholder: string }> = {
  energy_commission: {
    label: "Energy Commission Electrical License",
    placeholder: "e.g. Certified Domestic / Commercial Wiring License",
    issuerPlaceholder: "Energy Commission of Ghana",
  },
  nvti_cotvet: {
    label: "NVTI / CTVET Trade Certificate",
    placeholder: "e.g. Grade I Electrical / Plumbing Certificate",
    issuerPlaceholder: "NVTI / CTVET",
  },
  business_reg: {
    label: "Business Registration / GRA TIN",
    placeholder: "e.g. Registered Facility Maintenance Firm",
    issuerPlaceholder: "Office of the Registrar of Companies",
  },
  liability_insurance: {
    label: "Public Liability Insurance",
    placeholder: "e.g. Commercial Public Liability Cover",
    issuerPlaceholder: "e.g. Enterprise Insurance / Hollard",
  },
  trade_cert: {
    label: "Trade / Specialist Certification",
    placeholder: "e.g. Certified HVAC Technician / Master Tiler",
    issuerPlaceholder: "Issuing institution or guild",
  },
};

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Test-mode OTP. The real flow sends an SMS from the backend. */
export const DEMO_OTP = "123456";
