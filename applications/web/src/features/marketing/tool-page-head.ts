import type { MarketingToolPath } from "@/features/marketing/tool-directory";
import type { ToolPageCopy } from "@/lib/marketing-content";
import {
  breadcrumbSchema,
  breadcrumbTrail,
  canonicalUrl,
  faqSchema,
  jsonLdScript,
  seoMeta,
  webPageSchema,
  type BreadcrumbTrailItem,
} from "@/lib/seo";

export function marketingToolBreadcrumbs(name: string, path: MarketingToolPath): BreadcrumbTrailItem[] {
  return breadcrumbTrail({ name, path });
}

export function marketingToolHead(copy: ToolPageCopy, path: MarketingToolPath, breadcrumbs: BreadcrumbTrailItem[]) {
  return {
    links: [{ rel: "canonical", href: canonicalUrl(path) }],
    meta: seoMeta({ title: copy.seo.title, description: copy.seo.description, path }),
    scripts: [
      jsonLdScript(webPageSchema(copy.seo.title, copy.seo.description, path)),
      jsonLdScript(breadcrumbSchema(breadcrumbs)),
      jsonLdScript(faqSchema(path, copy.faq.items)),
    ],
  };
}
