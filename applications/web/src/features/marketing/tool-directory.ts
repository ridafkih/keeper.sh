export const MARKETING_TOOLS = [
  { path: "/tools/ics-viewer", label: "ICS file viewer" },
  { path: "/tools/ics-generator", label: "ICS file generator" },
  { path: "/tools/ics-validator", label: "ICS validator" },
  { path: "/tools/ics-to-csv", label: "ICS to CSV converter" },
  { path: "/tools/csv-to-ics", label: "CSV to ICS converter" },
] as const;

export type MarketingToolPath = (typeof MARKETING_TOOLS)[number]["path"];
