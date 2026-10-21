import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { EntityLink } from "./EntityLink";
import { isEntityHref, parseEntityHref } from "./entityRefs";

/** Renderer overrides shared by every markdown bubble. Defined once at module
 *  scope so react-markdown doesn't see a new object identity every render. */
const components: Components = {
  // Wide tables would otherwise blow past the bubble's max-width; give them
  // their own horizontal scroller.
  table: ({ node: _node, ...props }) => (
    <div className="md-table-wrap">
      <table {...props} />
    </div>
  ),
  // `onops://` links are references to things on the canvas (see
  // entityRefs.ts) and become clickable chips. Anything else has nowhere safe
  // to go — there is no shell bridge in the preload, and navigating would
  // replace the app itself. Show the target, don't follow it.
  a: ({ node: _node, href, children, ...props }) => {
    const entity = parseEntityHref(href);
    if (entity) return <EntityLink entity={entity}>{children}</EntityLink>;
    return (
      <a
        {...props}
        href={href}
        title={href}
        onClick={(e) => e.preventDefault()}
      >
        {children}
      </a>
    );
  },
};

const plugins = [remarkGfm];

/** The default transform blanks out unknown schemes, which would strip our
 *  entity references before the `a` override ever sees them. */
const urlTransform = (url: string) =>
  isEntityHref(url) ? url : defaultUrlTransform(url);

/** Assistant prose rendered as markdown. Never emits raw HTML: react-markdown
 *  drops it unless rehype-raw is installed, which it deliberately is not. */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={plugins}
        components={components}
        urlTransform={urlTransform}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
