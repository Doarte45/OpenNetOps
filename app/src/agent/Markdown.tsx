import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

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
  // There is no shell bridge in the preload, so a link has nowhere safe to go —
  // navigating would replace the app itself. Show the target, don't follow it.
  a: ({ node: _node, href, children, ...props }) => (
    <a
      {...props}
      href={href}
      title={href}
      onClick={(e) => e.preventDefault()}
    >
      {children}
    </a>
  ),
};

const plugins = [remarkGfm];

/** Assistant prose rendered as markdown. Never emits raw HTML: react-markdown
 *  drops it unless rehype-raw is installed, which it deliberately is not. */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={plugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
