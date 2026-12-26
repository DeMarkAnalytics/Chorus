"use client";

import {
  createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState,
  type ComponentProps, type ElementType,
} from "react";
import {
  Block, Streamdown, defaultRehypePlugins, defaultUrlTransform,
  type BlockProps, type Components, type UrlTransform,
} from "streamdown";
import { useTranslations } from "next-intl";

import { ChorusLink, useChorusHref } from "@/components/chorus-link";
import { FrontmatterCard } from "@/components/frontmatter-card";
import { WithOutsideHost } from "@/components/outside-host";
import { ReferenceCitation } from "@/components/reference-citation";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createCitationStore, type CitationStore } from "@/lib/reference-citation-store";
import { referenceUuid } from "@/lib/reference-citations";
import { copyText } from "@/lib/copy-text";
import { splitFrontmatter } from "@/lib/frontmatter";
import { cn } from "@/lib/utils";
import {
  streamdownPluginsFor,
  streamdownControls,
} from "@/lib/streamdown-plugins";

const CitationContext = createContext<CitationStore | null>(null);
// True when the caller draws links itself (`components.a`).
const CustomLinkContext = createContext(false);
const GuardOutsideContext = createContext(false);
const InsideLinkContext = createContext(false);
const citationUrlTransform: UrlTransform = (url, key, node) => {
  // Streamdown's transform is currently an identity function: its sanitizer
  // handles safety. Explicitly reject invalid refs after extending that schema.
  if (/^ref:/i.test(url)) {
    return key === "href" && node.tagName === "a" && referenceUuid(url) ? url : undefined;
  }
  return defaultUrlTransform(url, key, node);
};

// Inline links, link definitions, raw HTML links and bare addresses.
const LINKS = /(?:\[[^[\]]*)?\]\(\s*(?:<[^<>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)|\]:\s*\S+|\bhref\s*=\s*\S+|https?:\/\/[^\s<>)\]]+/gi;

interface HtmlNode {
  properties?: Record<string, unknown>;
  children?: HtmlNode[];
}

/**
 * Makes footnote links find their note. The sanitizer prefixes ids that already have the prefix,
 * and `scope` keeps the notes of two texts on one page apart.
 */
function footnoteTargets({ scope }: { scope: string }) {
  const visit = (node: HtmlNode) => {
    const { id, href } = node.properties ?? {};
    if (typeof id === "string" && id.startsWith("user-content-user-content-fn")) {
      node.properties!.id = id.replace("user-content-user-content-", `user-content-${scope}-`);
    }
    if (typeof href === "string" && href.startsWith("#user-content-fn")) {
      node.properties!.href = href.replace("#user-content-", `#user-content-${scope}-`);
    }
    node.children?.forEach(visit);
  };
  return visit;
}

/** An image from this server is drawn; any other is a link to it, so opening the text requests nothing. */
function guardedImage(NormalImage: ElementType<ComponentProps<"img">> | undefined, Link: ElementType<ComponentProps<"a">>) {
  return function GuardedImage(props: ComponentProps<"img"> & { node?: unknown }) {
    const t = useTranslations("markdown");
    const insideLink = useContext(InsideLinkContext);
    const src = typeof props.src === "string" ? props.src : undefined;
    const chorusSrc = useChorusHref(src);
    if (!src) return null;
    if (chorusSrc !== null) return NormalImage ? <NormalImage {...props} src={chorusSrc} /> : null;
    const label = props.alt ? t("imageNotLoaded", { name: props.alt }) : t("unnamedImageNotLoaded");
    return insideLink ? <span>{label}</span> : <Link href={src}>{label}</Link>;
  };
}

function CitationBlock({ components, rehypePlugins, ...props }: BlockProps) {
  const store = useContext(CitationContext)!;
  const customLink = useContext(CustomLinkContext);
  const guardOutside = useContext(GuardOutsideContext);
  const scope = useId().replace(/\W/g, "");
  const hasFootnotes = props.content.includes("[^");
  // Block receives Streamdown's merged components, including its private default
  // anchor. Delegating preserves link safety, styles and caller overrides.
  const mergedComponents = useMemo(() => {
    const NormalLink = components?.a as ElementType<ComponentProps<"a">> | undefined;
    if (!NormalLink && process.env.NODE_ENV !== "production") {
      // eslint-disable-next-line no-console -- surface upstream contract drift during development
      console.warn("Streamdown default anchor is unavailable; ordinary links will render as text.");
    }
    function CitationLink(props: ComponentProps<"a"> & { node?: unknown }) {
      const uuid = referenceUuid(props.href);
      // Footnote ids and labels are in the rest, and jump links need them.
      const { node, ...linkProps } = props;
      void node;
      const chorusHref = useChorusHref(props.href);
      const link = chorusHref !== null && !customLink ? (
        // Same look as Streamdown's own link.
        <ChorusLink
          {...linkProps}
          href={chorusHref}
          data-streamdown="link"
          className={cn("wrap-anywhere font-medium text-primary underline", props.className)}
        />
      ) : uuid ? (
        <ReferenceCitation uuid={uuid} store={store} guardOutside={guardOutside}>
          {props.children}
        </ReferenceCitation>
      ) : props.href === undefined || !NormalLink ? (
        <span className="text-muted-foreground">{props.children}</span>
      ) : guardOutside ? (
        <WithOutsideHost url={props.href}><NormalLink {...props} /></WithOutsideHost>
      ) : <NormalLink {...props} />;
      return <InsideLinkContext.Provider value={true}>{link}</InsideLinkContext.Provider>;
    }
    return {
      ...components,
      a: CitationLink,
      // A <picture> can name its images on <source> too.
      ...(guardOutside && {
        img: guardedImage(components?.img as ElementType<ComponentProps<"img">> | undefined, CitationLink),
        source: () => null,
      }),
    } as Components;
  }, [components, customLink, guardOutside, store]);
  // Extend the already-resolved sanitizer, after Streamdown adds custom tags.
  const plugins = useMemo(() => {
    let patched = false;
    const plugins = rehypePlugins?.map((plugin) => {
      const sanitize = defaultRehypePlugins.sanitize;
      if (!Array.isArray(plugin) || !Array.isArray(sanitize) || plugin[0] !== sanitize[0]) return plugin;
      patched = true;
      const schema = plugin[1] as { protocols?: Record<string, string[]> };
      return [plugin[0], {
        ...schema,
        protocols: { ...schema.protocols, href: [...(schema.protocols?.href ?? []), "ref"] },
      }] as typeof plugin;
    });
    if (!patched && process.env.NODE_ENV !== "production") {
      // eslint-disable-next-line no-console -- surface upstream contract drift during development
      console.warn("Streamdown sanitizer was not found; evidence links may be blocked.");
    }
    // Streamdown caches processors by plugin options, so the scope must be one. Only texts with
    // footnotes get it, so that all others still share a processor.
    return hasFootnotes && plugins ? [...plugins, [footnoteTargets, { scope }] as (typeof plugins)[number]] : plugins;
  }, [hasFootnotes, rehypePlugins, scope]);
  // Streamdown's paragraphs compare source positions, not text, so a link changed to one of the
  // same length would stay stale. A new key redraws only the blocks whose links changed.
  const linkKey = /^\s*(?:```|~~~)/.test(props.content) ? undefined : props.content.match(LINKS)?.join("|");
  return <Block key={linkKey} {...props} components={mergedComponents} rehypePlugins={plugins} />;
}

// Custom-tag passthrough for Streamdown. The comment mention path
// (ContentWithMentions' opt-in `renderMention`) passes a `<chorus-mention>` custom
// tag mapping so an agent @mention renders as a real, interactive React node
// (MentionBadge) instead of imperatively-injected DOM — which a Radix Popover
// cannot live inside. `literalTagContent` keeps the tag's child label out of the
// markdown parser, and `allowedTags` whitelists the tag + its attributes through
// Streamdown's sanitizer.
export interface MarkdownContentProps {
  children: string;
  /** react-markdown-style element overrides (e.g. a custom `<chorus-mention>`). */
  components?: Components;
  /** Custom tags + permitted attributes allowed through sanitization. */
  allowedTags?: Record<string, string[]>;
  /** Tags whose children are treated as plain text (no markdown parsing). */
  literalTagContent?: string[];
  /**
   * For text that must not mislead or report its reader: a link that leaves Chorus names its host,
   * and no image is loaded from outside. A diagram can load images too, so it stays as its source.
   */
  guardOutside?: boolean;
}

function useDarkClass(): boolean {
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const update = () => setIsDark(root.classList.contains("dark"));
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

export function MarkdownContent({
  children,
  components,
  allowedTags,
  literalTagContent,
  guardOutside = false,
}: MarkdownContentProps) {
  const isDark = useDarkClass();
  const common = useTranslations("common");
  const [copyFailed, setCopyFailed] = useState(false);
  const copyAttempt = useRef(0);
  const copyToClipboard = useCallback(async (text: string, html?: string) => {
    const attempt = ++copyAttempt.current;
    setCopyFailed(false);
    try {
      await copyText(text, html);
    } catch (error) {
      if (attempt === copyAttempt.current) setCopyFailed(true);
      throw error;
    }
  }, []);
  const [citations] = useState(createCitationStore);
  useEffect(() => {
    window.addEventListener("focus", citations.refreshAll);
    return () => window.removeEventListener("focus", citations.refreshAll);
  }, [citations]);

  // A leading YAML frontmatter block is lifted out of the body and rendered as
  // a metadata card. `splitFrontmatter` only recognizes a flat key/value
  // mapping at offset 0 and otherwise returns the input untouched, so content
  // without frontmatter (`entries === null`) hands Streamdown the exact same
  // string as before — that identity is the regression guarantee for every
  // existing surface. Don't "simplify" this into a conditional strip.
  const { entries, body } = useMemo(() => splitFrontmatter(children), [children]);

  const mermaidOptions = useMemo(
    () => ({ config: { theme: isDark ? "dark" : "default" } as const }),
    [isDark],
  );

  // Theme-aware plugin set: the code plugin must emit dark Shiki vars in dark
  // (see streamdown-plugins.ts). Memoized so the plugin instance is stable per
  // theme; the `key` below already forces a remount + re-tokenize on flip.
  const plugins = useMemo(() => {
    const all = streamdownPluginsFor(isDark);
    return guardOutside ? { code: all.code } : all;
  }, [guardOutside, isDark]);

  // Mermaid caches its singleton inside Streamdown; passing a new `mermaid` prop
  // updates config but does not re-paint already-rendered SVGs. The `key` forces
  // React to tear down and rebuild the subtree on theme change, which is what
  // actually triggers the repaint. Don't drop the key while keeping the prop —
  // the prop alone won't repaint cached diagrams and the bug returns silently.
  //
  // Caller components and mention tag configuration still reach Streamdown.
  return (
    <CitationContext.Provider value={citations}>
      <CustomLinkContext.Provider value={!!components?.a}>
      <GuardOutsideContext.Provider value={guardOutside}>
      <TooltipProvider>
        {entries && <FrontmatterCard entries={entries} />}
        <Streamdown
          key={isDark ? "dark" : "light"}
          plugins={plugins}
          controls={streamdownControls}
          copyToClipboard={copyToClipboard}
          mermaid={mermaidOptions}
          components={components}
          allowedTags={allowedTags}
          literalTagContent={literalTagContent}
          BlockComponent={CitationBlock}
          urlTransform={citationUrlTransform}
        >
          {body}
        </Streamdown>
        {copyFailed && <p role="alert" className="mt-2 text-sm text-destructive">{common("copyFailed")}</p>}
      </TooltipProvider>
      </GuardOutsideContext.Provider>
      </CustomLinkContext.Provider>
    </CitationContext.Provider>
  );
}
