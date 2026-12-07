import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import markdownitContainer, { ContainerOpts } from "markdown-it-container";
import { useLinkContext } from "@/src/hooks/navigation-hooks";
import parse, {
  DOMNode,
  domToReact,
  HTMLReactParserOptions,
} from "html-react-parser";
import { Link, LinkProps } from "@/src/routing/index";
import { CodeBlock } from "./code-block";
import { Badge } from "@/src/components/ui/badge";
import { ResponsiveTooltip } from "@/src/components/adaptable/responsive-tooltip";
import {
  AnchorHTMLAttributes,
  DetailedHTMLProps,
  ImgHTMLAttributes,
  useContext,
  useMemo,
  createContext,
} from "react";
import { cn } from "@/src/lib/utils";
import DOMPurify from "dompurify";
import { RoutePath } from "@/src/routing/routes";
import footnotePlugin from "markdown-it-footnote";
// @ts-expect-error pkg doesn't have types
import markdownitSub from "markdown-it-sub";
// @ts-expect-error pkg doesn't have types
import markdownitSup from "markdown-it-sup";
import { ErrorBoundary } from "react-error-boundary";
import { isVideoUrl } from "@/src/lib/video";

const COMMUNITY_BANG =
  /^!([A-Za-z0-9_-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})$/;

const Context = createContext({
  insideLink: false,
  hideAltTooltip: false,
});

function DisableLinks({ children }: { children: React.ReactNode }) {
  const ctx = useContext(Context);
  const value = useMemo(() => ({ ...ctx, insideLink: true }), [ctx]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

function DisableAltTooltip({ children }: { children: React.ReactNode }) {
  const ctx = useContext(Context);
  const value = useMemo(() => ({ ...ctx, hideAltTooltip: true }), [ctx]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function registerSpoilerPlugin(md: MarkdownIt) {
  md.use(markdownitContainer, "spoiler", {
    validate(params) {
      return /^spoiler\s+(.*)$/.test(params.trim());
    },

    render(tokens: Token[], idx: number) {
      const m = tokens[idx]!.info.trim().match(/^spoiler\s+(.*)$/);
      const summary = m?.[1] ? md.utils.escapeHtml(m[1]) : "";

      if (tokens[idx]!.nesting === 1) {
        // opening tag
        return `<details><summary>${summary}</summary>\n`;
      } else {
        // closing tag
        return "</details>\n";
      }
    },
  } satisfies ContainerOpts);
}

function SafeRouterLink<Path extends RoutePath>(props: LinkProps<Path>) {
  const { insideLink } = useContext(Context);
  return insideLink ? (
    <span {...(props as any)} />
  ) : (
    <ErrorBoundary fallback={<span {...(props as any)} />}>
      <Link {...props}>
        <DisableLinks>{props.children}</DisableLinks>
      </Link>
    </ErrorBoundary>
  );
}

function SafeAnchor(
  props: DetailedHTMLProps<
    AnchorHTMLAttributes<HTMLAnchorElement>,
    HTMLAnchorElement
  >,
) {
  const { insideLink } = useContext(Context);
  return insideLink ? (
    <span {...props} className={cn("underline", props.className)} />
  ) : (
    <a {...props}>
      <DisableLinks>{props.children}</DisableLinks>
    </a>
  );
}

// Links to audio files render as an inline player
const AUDIO_URL = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)(?:[?#]|$)/i;

function AudioPlayer({ src, label }: { src: string; label: string | null }) {
  const { insideLink } = useContext(Context);
  if (insideLink) {
    return <span className="underline">{label ?? src}</span>;
  }
  return (
    <span className="block my-2">
      <audio
        controls
        preload="none"
        src={src}
        aria-label={label ?? undefined}
        title={label ?? undefined}
        className="w-full max-w-md"
      />
    </span>
  );
}

// Links to video files, and images with a video src (lemmy-ui inserts
// uploaded videos as images), render as an inline player
function VideoPlayer({ src, label }: { src: string; label: string | null }) {
  const { insideLink } = useContext(Context);
  if (insideLink) {
    return <span className="underline">{label ?? src}</span>;
  }
  return (
    <span className="block my-2">
      <video
        controls
        playsInline
        preload="metadata"
        src={src}
        aria-label={label ?? undefined}
        title={label ?? undefined}
        className="w-full max-w-md max-h-[70vh] rounded-md bg-black"
      />
    </span>
  );
}

function Image(
  props: DetailedHTMLProps<
    ImgHTMLAttributes<HTMLImageElement>,
    HTMLImageElement
  >,
) {
  const linkCtx = useLinkContext();
  const { hideAltTooltip } = useContext(Context);
  if (props.src && isVideoUrl(props.src)) {
    return <VideoPlayer src={props.src} label={props.alt || null} />;
  }
  if (props.src) {
    return (
      <span className="relative inline-block">
        <SafeRouterLink
          to={`${linkCtx.root}lightbox/:imgUrl`}
          params={{
            imgUrl: encodeURIComponent(props.src),
          }}
        >
          <img {...props} />
        </SafeRouterLink>
        {props.alt && !hideAltTooltip && (
          <ResponsiveTooltip
            className="absolute right-1.5 bottom-1.5 z-10"
            trigger={
              <Badge variant="outline" aria-label="Show alt text for image">
                Alt
              </Badge>
            }
            content={props.alt}
          />
        )}
      </span>
    );
  }
  return <img {...props} />;
}

const options: (
  root: "/home/" | "/communities/" | "/inbox/",
) => HTMLReactParserOptions = (root) => ({
  replace: (domNode) => {
    // Check if the node is an anchor element
    if (domNode.type === "tag" && domNode.name === "a" && domNode.attribs) {
      const href = domNode.attribs["href"] ?? "";
      const textContent =
        domNode.children[0] && "data" in domNode.children[0]
          ? domNode.children[0].data
          : null;

      // Replace "!community@server" with "/selected-tab/c/community"
      if (textContent && COMMUNITY_BANG.test(textContent)) {
        const href = `${root}c/${textContent.substring(1)}`;
        return (
          <SafeRouterLink to={href as never} params={{} as never}>
            {domToReact(domNode.children as DOMNode[], options(root))}
          </SafeRouterLink>
        );
      }

      // Replace "/c/community" with "/selected-tab/c/community"
      if (/^\/c\/[^/]+$/i.test(href)) {
        return (
          <SafeRouterLink
            to={(root + href.substring(1)) as never}
            params={{} as never}
          >
            {domToReact(domNode.children as DOMNode[], options(root))}
          </SafeRouterLink>
        );
      }

      // Replace "/u/community" with "/selected-tab/u/community"
      if (/^\/u\/[^/]+$/i.test(href)) {
        return (
          <SafeRouterLink
            to={(root + href.substring(1)) as never}
            params={{} as never}
          >
            {domToReact(domNode.children as DOMNode[], options(root))}
          </SafeRouterLink>
        );
      }

      if (AUDIO_URL.test(href)) {
        return <AudioPlayer src={href} label={textContent} />;
      }

      if (isVideoUrl(href)) {
        return <VideoPlayer src={href} label={textContent} />;
      }

      if (href.startsWith("/")) {
        return (
          <SafeRouterLink to={href as never} params={{} as never}>
            {domToReact(domNode.children as DOMNode[], options(root))}
          </SafeRouterLink>
        );
      } else if (href.startsWith("#")) {
        return (
          <SafeAnchor href={href}>
            {domToReact(domNode.children as DOMNode[], options(root))}
          </SafeAnchor>
        );
      } else {
        return (
          <SafeAnchor href={href} target="_blank" rel="noreferrer noopener">
            {domToReact(domNode.children as DOMNode[], options(root))}
          </SafeAnchor>
        );
      }
    }

    if (domNode.type === "tag" && domNode.name === "code") {
      // Extract language from class, e.g., "language-js".
      const classAttr = domNode.attribs?.["class"] || "";
      const match = classAttr.match(/language-(\w+)/);
      const language = match && match[1] ? match[1] : "plaintext";
      // Assume the code is stored as text in the first child.
      const code =
        domNode.children[0] && "data" in domNode.children[0]
          ? domNode.children[0].data || ""
          : "";

      // Replace the node with our CodeBlock component.
      return <CodeBlock language={language} code={code} />;
    }

    if (domNode.type === "tag" && domNode.name === "img") {
      return <Image {...domNode.attribs} />;
    }

    if (domNode.type === "tag" && domNode.name === "table") {
      return (
        <div className="overflow-x-auto">
          <table {...domNode.attribs}>
            {domToReact(domNode.children as DOMNode[], options(root))}
          </table>
        </div>
      );
    }
  },
});

function createMd(root: ReturnType<typeof useLinkContext>["root"]) {
  const md = MarkdownIt({
    linkify: true,
    html: true,
  });

  md.use(footnotePlugin);
  md.use(markdownitSub);
  md.use(markdownitSup);

  // Extend linkify for lemmy links starting with "!"
  md.linkify.add("!", {
    // The validate function checks that the text starting at position pos
    // matches our desired lemmy link pattern.
    validate(text, pos) {
      // Attempt to match the pattern: !community@host
      const tail = text.slice(pos);
      const match = tail.match(/^([\w-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
      if (match) {
        // Return the length of the matched text.
        return match[0].length;
      }
      return 0;
    },
    // The normalize function lets us customize how the matched text becomes a URL.
    normalize(match) {
      match.url = `${root}c/${match.raw.substring(1)}`;
    },
  });

  md.linkify.add("@", {
    // The validate function checks that the text starting at position pos
    // matches our desired lemmy link pattern.
    validate(text, pos) {
      // Attempt to match the pattern: @user@host
      const tail = text.slice(pos);
      const match = tail.match(/^([\w-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
      if (match) {
        // Return the length of the matched text.
        return match[0].length;
      }
      return 0;
    },
    // The normalize function lets us customize how the matched text becomes a URL.
    normalize(match) {
      match.url = `${root}u/${match.raw.substring(1)}`;
    },
  });

  registerSpoilerPlugin(md);
  keepLeadingIdeographicSpace(md);

  return md;
}

/**
 * Chinese text indents a paragraph's first line with two ideographic spaces
 * (U+3000), typed by the author. markdown-it trims them off a paragraph, so
 * put back the ones that preceded the paragraph's first line in the source.
 */
export function keepLeadingIdeographicSpace(md: MarkdownIt) {
  md.core.ruler.after("block", "keep_leading_ideographic_space", (state) => {
    const lines = state.src.split("\n");
    state.tokens.forEach((token, i) => {
      const inline = state.tokens[i + 1];
      if (token.type !== "paragraph_open" || inline?.type !== "inline") {
        return;
      }
      const line = inline.map ? lines[inline.map[0]] : undefined;
      if (!line || !inline.content) {
        return;
      }
      const start = line.indexOf(inline.content.split("\n", 1)[0] ?? "");
      const indent = start > 0 ? /\u3000+$/.exec(line.slice(0, start)) : null;
      if (indent) {
        inline.content = indent[0] + inline.content;
      }
    });
  });
}

const RENDERERS: Record<ReturnType<typeof useLinkContext>["root"], MarkdownIt> =
  {
    "/home/": createMd("/home/"),
    "/inbox/": createMd("/inbox/"),
    "/communities/": createMd("/communities/"),
  };

export function MarkdownRenderer({
  markdown,
  className,
  dim,
  disableLinks,
  hideAltTooltip,
  id,
}: {
  markdown: string;
  className?: string;
  dim?: boolean;
  disableLinks?: boolean;
  hideAltTooltip?: boolean;
  id?: string;
}) {
  const root = useLinkContext().root;
  let content = (
    <div
      className={cn("markdown-content", dim && "text-foreground/70", className)}
      id={id}
    >
      {parse(
        DOMPurify.sanitize(RENDERERS[root].render(markdown)),
        options(root),
      )}
    </div>
  );
  if (hideAltTooltip) {
    content = <DisableAltTooltip>{content}</DisableAltTooltip>;
  }
  if (disableLinks) {
    content = <DisableLinks>{content}</DisableLinks>;
  }
  return content;
}
