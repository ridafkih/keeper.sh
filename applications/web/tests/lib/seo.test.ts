import { describe, expect, it } from "vitest";
import {
  BRAND_DISAMBIGUATION,
  blogPostingSchema,
  canonicalUrl,
  collectionPageSchema,
  faqPageSchema,
  faqSchema,
  jsonLdScript,
  markdownAlternateLink,
  offerCatalogSchema,
  organizationSchema,
  personSchema,
  seoHead,
  seoMeta,
  softwareApplicationSchema,
  techArticleSchema,
  webPageSchema,
} from "@/lib/seo";
import { marketingCopy } from "@/lib/marketing-copy";

const GENERIC_IMAGE_URL = "https://www.keeper.sh/open-graph.png";

const post = {
  title: "How Calendar Sync Actually Works",
  description: "A long-form explainer.",
  path: "/blog/how-calendar-sync-actually-works",
  createdAt: "2026-08-01",
  updatedAt: "2026-08-02",
  tags: ["calendar"],
};

function findMeta(meta: ReturnType<typeof seoMeta>, key: string) {
  return meta.find((entry) => "property" in entry && entry.property === key
    || "name" in entry && entry.name === key);
}

describe("canonicalUrl", () => {
  it("keeps the trailing slash on the homepage", () => {
    expect(canonicalUrl("/")).toBe("https://www.keeper.sh/");
  });

  it("treats an empty path as the homepage", () => {
    expect(canonicalUrl("")).toBe("https://www.keeper.sh/");
  });

  it("preserves nested paths verbatim", () => {
    expect(canonicalUrl("/blog/why-keeper")).toBe("https://www.keeper.sh/blog/why-keeper");
    expect(canonicalUrl("/pricing/")).toBe("https://www.keeper.sh/pricing/");
  });

  it("collapses duplicate leading slashes", () => {
    expect(canonicalUrl("//pricing")).toBe("https://www.keeper.sh/pricing");
  });
});

describe("organizationSchema", () => {
  it("publishes the brand under both the domain name and the bare word", () => {
    expect(organizationSchema["@graph"]).toContainEqual(
      expect.objectContaining({
        "@type": "Organization",
        name: "Keeper.sh",
        alternateName: "Keeper",
      }),
    );
  });

  it("keeps the brand disambiguation in structured data only", () => {
    expect(organizationSchema["@graph"]).toContainEqual(
      expect.objectContaining({
        "@type": "Organization",
        disambiguatingDescription: BRAND_DISAMBIGUATION,
      }),
    );
    expect(BRAND_DISAMBIGUATION).toContain("Keeper Security");
  });
});

describe("seoMeta", () => {
  it("falls back to the generic share image", () => {
    const meta = seoMeta({
      title: "Pricing",
      description: "Plans and pricing.",
      path: "/pricing",
    });

    expect(findMeta(meta, "og:image")).toEqual({
      content: GENERIC_IMAGE_URL,
      property: "og:image",
    });
    expect(findMeta(meta, "twitter:image")).toEqual({
      content: GENERIC_IMAGE_URL,
      name: "twitter:image",
    });
  });

  it("resolves a site-relative image path against the www host", () => {
    const meta = seoMeta({
      title: "Pricing",
      description: "Plans and pricing.",
      path: "/pricing",
      imagePath: "/open-graph/pricing.png",
    });

    expect(findMeta(meta, "og:image")).toEqual({
      content: "https://www.keeper.sh/open-graph/pricing.png",
      property: "og:image",
    });
    expect(findMeta(meta, "twitter:image")).toEqual({
      content: "https://www.keeper.sh/open-graph/pricing.png",
      name: "twitter:image",
    });
  });

  it("leaves a title that already names the brand without a suffix", () => {
    const meta = seoMeta({
      title: "Keeper.sh pricing: free plan and $9 a month Pro",
      description: "Plans and pricing.",
      path: "/pricing",
      brandPosition: "none",
    });

    expect(meta[0]).toEqual({ title: "Keeper.sh pricing: free plan and $9 a month Pro" });
  });

  it("skips the brand suffix when the title already names Keeper.sh", () => {
    const meta = seoMeta({
      title: "OneCal alternative: Keeper.sh vs OneCal",
      description: "A comparison.",
      path: "/compare/onecal-alternative",
    });

    expect(meta[0]).toEqual({ title: "OneCal alternative: Keeper.sh vs OneCal" });
  });

  it("adds the brand suffix when the title does not name Keeper.sh", () => {
    const meta = seoMeta({
      title: "Self-hosted calendar servers compared",
      description: "A comparison.",
      path: "/blog/open-source-calendar-sync",
    });

    expect(meta[0]).toEqual({ title: "Self-hosted calendar servers compared · Keeper.sh" });
  });

  it("keeps the declared image dimensions at 1200x630", () => {
    const meta = seoMeta({
      title: "Pricing",
      description: "Plans and pricing.",
      path: "/pricing",
      imagePath: "/open-graph/pricing.png",
    });

    expect(findMeta(meta, "og:image:width")).toEqual({
      content: "1200",
      property: "og:image:width",
    });
    expect(findMeta(meta, "og:image:height")).toEqual({
      content: "630",
      property: "og:image:height",
    });
  });
});

describe("seoHead", () => {
  it("derives the canonical link from the page path", () => {
    const head = seoHead({
      title: "Pricing",
      description: "Plans and pricing.",
      path: "/pricing",
    });

    expect(head.links).toEqual([
      { rel: "canonical", href: "https://www.keeper.sh/pricing" },
    ]);
  });

  it("keeps the canonical alongside the links a page adds", () => {
    const head = seoHead({
      title: "Blog",
      description: "Posts.",
      path: "/blog",
      links: [{ rel: "alternate", href: "https://www.keeper.sh/rss.xml", type: "application/rss+xml" }],
    });

    expect(head.links.filter((link) => link.rel === "canonical")).toHaveLength(1);
    expect(head.links).toHaveLength(2);
  });

  it("appends the page's own meta tags after the shared ones", () => {
    const head = seoHead({
      title: "How Calendar Sync Actually Works",
      description: "A long-form explainer.",
      path: "/blog/how-calendar-sync-actually-works",
      type: "article",
      meta: [{ content: "calendar", property: "article:tag" }],
    });

    expect(findMeta(head.meta, "og:type")).toEqual({ content: "article", property: "og:type" });
    expect(head.meta[head.meta.length - 1]).toEqual({
      content: "calendar",
      property: "article:tag",
    });
  });

  it("passes the page's structured data through untouched", () => {
    const script = jsonLdScript(webPageSchema("Pricing", "Plans and pricing.", "/pricing"));
    const head = seoHead({
      title: "Pricing",
      description: "Plans and pricing.",
      path: "/pricing",
      scripts: [script],
    });

    expect(head.scripts).toEqual([script]);
  });

  it("emits no structured data when a page declares none", () => {
    const head = seoHead({ title: "Terms", description: "Terms.", path: "/terms" });

    expect(head.scripts).toEqual([]);
  });
});

describe("webPageSchema", () => {
  it("builds a fragment identifier without a double slash", () => {
    expect(webPageSchema("Home", "Home page", "/")["@id"]).toBe("https://www.keeper.sh/#webpage");
    expect(webPageSchema("Home", "Home page", "")["@id"]).toBe("https://www.keeper.sh/#webpage");
  });

  it("keeps the published identifier for nested pages", () => {
    const schema = webPageSchema("Privacy Policy", "Privacy policy", "/privacy");
    expect(schema["@id"]).toBe("https://www.keeper.sh/privacy/#webpage");
    expect(schema.url).toBe("https://www.keeper.sh/privacy");
  });
});

describe("blogPostingSchema", () => {
  it("falls back to the generic share image", () => {
    expect(blogPostingSchema(post).image).toBe(GENERIC_IMAGE_URL);
  });

  it("uses the post image when one is provided", () => {
    expect(
      blogPostingSchema({
        ...post,
        imagePath: "/open-graph/how-calendar-sync-actually-works.png",
      }).image,
    ).toBe(
      "https://www.keeper.sh/open-graph/how-calendar-sync-actually-works.png",
    );
  });

  it("keeps the published identifier", () => {
    const schema = blogPostingSchema({
      title: "Why Keeper",
      description: "A post",
      path: "/blog/why-keeper",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-02",
      tags: ["calendar"],
    });
    expect(schema["@id"]).toBe("https://www.keeper.sh/blog/why-keeper/#blogposting");
    expect(schema.url).toBe("https://www.keeper.sh/blog/why-keeper");
  });
});

describe("techArticleSchema", () => {
  it("types docs pages as TechArticle with their own identifier", () => {
    const schema = techArticleSchema({ ...post, path: "/docs/plans-and-limits" });
    expect(schema["@type"]).toBe("TechArticle");
    expect(schema["@id"]).toBe("https://www.keeper.sh/docs/plans-and-limits/#techarticle");
  });
});

describe("jsonLdScript", () => {
  it("keeps markup-significant characters out of the script body", () => {
    const text = "</script><!-- & \u2028\u2029";
    const script = jsonLdScript({ text });

    expect(script.children).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(script.children)).toEqual({ text });
  });
});

describe("markdownAlternateLink", () => {
  it("points at the page's markdown version", () => {
    expect(markdownAlternateLink("/docs/plans-and-limits")).toEqual({
      rel: "alternate",
      type: "text/markdown",
      href: "https://www.keeper.sh/docs/plans-and-limits.md",
    });
  });
});

describe("personSchema", () => {
  const PERSON_ID = "https://www.keeper.sh/about/#person";

  it("is identified by the about page", () => {
    const schema = personSchema("The maintainer.");
    expect(schema["@id"]).toBe(PERSON_ID);
    expect(schema.url).toBe("https://www.keeper.sh/about");
    expect(schema.mainEntityOfPage).toEqual({ "@id": "https://www.keeper.sh/about/#webpage" });
  });

  it("claims both author profiles", () => {
    expect(personSchema("The maintainer.").sameAs).toEqual([
      "https://github.com/ridafkih",
      "https://rida.dev",
    ]);
  });

  it("is the author a blog post points at and the organization's founder", () => {
    const reference = {
      "@id": PERSON_ID,
      "@type": "Person",
      name: "Rida F'kih",
      url: "https://www.keeper.sh/about",
    };

    expect(blogPostingSchema(post).author).toEqual(reference);
    expect(organizationSchema["@graph"][0]).toMatchObject({ founder: reference });
  });

  it("names the person everywhere it is referenced, because the node itself is only on /about", () => {
    const { author } = blogPostingSchema(post);

    expect(author["@type"]).toBe("Person");
    expect(author.name).toBe(personSchema("The maintainer.").name);
  });
});

describe("collectionPageSchema", () => {
  it("keeps the published identifier", () => {
    expect(collectionPageSchema("/blog", "Blog", [])["@id"]).toBe(
      "https://www.keeper.sh/blog/#collectionpage",
    );
  });

  it("lists every entry under the collection it belongs to", () => {
    const schema = collectionPageSchema("/compare", "Compare", [
      { slug: "onecal-alternative", metadata: { title: "OneCal Alternative" } },
    ]);

    expect(schema.name).toBe("Compare");
    expect(schema.mainEntity.itemListElement[0].url).toBe(
      "https://www.keeper.sh/compare/onecal-alternative",
    );
  });
});

const FAQ_ITEM = [{ question: "What is this?", answer: "A calendar syncing tool." }];

describe("faqSchema", () => {
  it("builds a fragment identifier without a double slash", () => {
    expect(faqSchema("/", FAQ_ITEM)["@id"]).toBe("https://www.keeper.sh/#faq");
    expect(faqSchema("", FAQ_ITEM)["@id"]).toBe("https://www.keeper.sh/#faq");
  });

  it("keeps the published identifier for nested pages", () => {
    expect(faqSchema("/pricing", FAQ_ITEM)["@id"]).toBe("https://www.keeper.sh/pricing/#faq");
  });
});

describe("faqPageSchema", () => {
  it("builds a fragment identifier without a double slash", () => {
    expect(faqPageSchema("/", FAQ_ITEM)["@id"]).toBe("https://www.keeper.sh/#faqpage");
    expect(faqPageSchema("", FAQ_ITEM)["@id"]).toBe("https://www.keeper.sh/#faqpage");
  });
});

describe("offerCatalogSchema", () => {
  it("builds a fragment identifier without a double slash", () => {
    expect(offerCatalogSchema("/", [])["@id"]).toBe("https://www.keeper.sh/#offercatalog");
    expect(offerCatalogSchema("", [])["@id"]).toBe("https://www.keeper.sh/#offercatalog");
  });
});

describe("softwareApplicationSchema", () => {
  it("offers Free, monthly Pro, and yearly Pro at 79 USD", () => {
    const { offers } = softwareApplicationSchema(marketingCopy.softwareSchema);

    expect(offers).toEqual([
      expect.objectContaining({
        "@type": "Offer",
        name: "Free",
        price: "0",
        priceCurrency: "USD",
      }),
      expect.objectContaining({
        "@type": "Offer",
        name: "Pro",
        price: "9.00",
        priceCurrency: "USD",
        priceSpecification: expect.objectContaining({
          billingDuration: "P1M",
          price: "9.00",
          priceCurrency: "USD",
        }),
      }),
      expect.objectContaining({
        "@type": "Offer",
        name: "Pro",
        price: "79.00",
        priceCurrency: "USD",
        priceSpecification: expect.objectContaining({
          billingDuration: "P1Y",
          price: "79.00",
          priceCurrency: "USD",
        }),
      }),
    ]);
  });

  it("does not invent an aggregate rating", () => {
    expect(softwareApplicationSchema(marketingCopy.softwareSchema)).not.toHaveProperty("aggregateRating");
  });
});
