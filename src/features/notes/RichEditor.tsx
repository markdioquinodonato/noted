import { useNavigate } from 'react-router';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getNoteFont } from '@/lib/fonts';
import {
  ArrowDown,
  ArrowUp,
  Bold,
  ChevronDown,
  Columns3,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Pilcrow,
  MoreHorizontal,
  Quote,
  Redo2,
  Rows3,
  SquareCode,
  Strikethrough,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import { Placeholder } from '@tiptap/extensions';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { modKey } from '@/components/common';
import {
  EditorContent,
  useEditor,
  useEditorState,
  type Editor,
  type JSONContent,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Highlight from '@tiptap/extension-highlight';
import { TableKit } from '@tiptap/extension-table';
import { Markdown } from '@tiptap/markdown';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { readRich, serializeRich, textDocument } from '@/lib/richText';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const textExtensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    link: {
      openOnClick: false,
      protocols: ['https', 'http', 'mailto'],
      HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      isAllowedUri: (url, ctx) => /^\/notes\/[0-9a-f-]{36}$/i.test(url) || ctx.defaultValidate(url),
    },
  }),
  TaskList,
  TaskItem.extend({ draggable: true }).configure({ nested: true }),
  Highlight,
];

export const richExtensions = [
  ...textExtensions,
  TableKit.configure({ table: { resizable: false } }),
  Markdown,
];

function moveTask(editor: Editor, direction: -1 | 1) {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name !== 'taskItem') continue;
    const parent = $from.node(depth - 1),
      index = $from.index(depth - 1);
    const other = index + direction;
    if (other < 0 || other >= parent.childCount) return;
    const node = $from.node(depth),
      start = $from.before(depth),
      neighbor = parent.child(other);
    editor.view.dispatch(
      editor.state.tr
        .delete(start, start + node.nodeSize)
        .insert(start + direction * neighbor.nodeSize, node),
    );
    return;
  }
}

export interface RichEditorHandle {
  focus(): void;
  getEditor(): Editor | null;
  openLink(trigger: HTMLButtonElement): void;
}
interface Props {
  initialContent: string;
  readOnly: boolean;
  onReady(editor: Editor | null): void;
  onLinkClose(event: Event, trigger: HTMLButtonElement | null): void;
  fontSize: number;
  onChange(content: string): void;
  onBlur(): void;
  autoFocus?: boolean;
  /** Writing font id for this note; saved with the content. */
  font?: string;
}

const editorExtensions = [
  ...textExtensions,
  TableKit.configure({ table: { resizable: false, renderWrapper: true } }),
  Markdown,
  Placeholder.configure({ placeholder: 'Start writing…' }),
];

export const RichEditor = forwardRef<RichEditorHandle, Props>(function RichEditor(
  { initialContent, readOnly, onReady, onLinkClose, fontSize, onChange, onBlur, autoFocus, font },
  ref,
) {
  const navigate = useNavigate();
  const [linkOpen, setLinkOpen] = useState(false);
  const [url, setUrl] = useState('');
  const linkTrigger = useRef<HTMLButtonElement | null>(null);
  const appliedLink = useRef(false);
  const fontRef = useRef(font);
  useEffect(() => {
    fontRef.current = font;
  }, [font]);
  const writing = getNoteFont(font);
  const editor = useEditor({
    extensions: editorExtensions,
    content: readRich(initialContent)?.doc ?? textDocument(initialContent),
    editable: !readOnly,
    autofocus: autoFocus ? 'start' : false,
    editorProps: {
      handleClick: (_view, _pos, event) => {
        const anchor = (event.target as HTMLElement).closest('a');
        const href = anchor?.getAttribute('href');
        if ((event.ctrlKey || event.metaKey) && href && /^\/notes\/[0-9a-f-]{36}$/i.test(href)) {
          event.preventDefault();
          navigate(href);
          return true;
        }
        return false;
      },
      attributes: {
        role: 'textbox',
        'aria-label': 'Note content',
        'aria-multiline': 'true',
        class: 'noted-prose outline-none',
      },
    },
    onUpdate: ({ editor: e }) =>
      onChange(
        serializeRich(
          e.getJSON(),
          e.getText({ blockSeparator: '\n' }),
          e.getMarkdown(),
          fontRef.current,
        ),
      ),
    onBlur,
  });
  if (editor && editor.isEditable === readOnly) editor.setEditable(!readOnly, false);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        if (!editor || editor.isDestroyed) return;
        // commands.focus() defers to the next animation frame; move DOM focus now so
        // keys typed right after Enter in the title land in the body, not the title.
        editor.view.focus();
        editor.commands.focus();
      },
      getEditor: () => editor,
      openLink: (trigger) => {
        if (!editor || !editor.isEditable) return;
        linkTrigger.current = trigger;
        appliedLink.current = false;
        setUrl(editor.getAttributes('link').href ?? '');
        setLinkOpen(true);
      },
    }),
    [editor],
  );
  useEffect(() => {
    onReady(editor);
    return () => onReady(null);
  }, [editor, onReady]);
  if (!editor) return null;
  const tasks: JSONContent[] = [];
  const collect = (node: JSONContent) => {
    if (node.type === 'taskItem') tasks.push(node);
    node.content?.forEach(collect);
  };
  collect(editor.getJSON() as JSONContent);
  return (
    <>
      {tasks.length > 0 && (
        <p className="mb-3 text-xs text-muted-foreground" role="status">
          {tasks.filter((t) => t.attrs?.checked).length} of {tasks.length} tasks complete · Drag a
          task handle to reorder
        </p>
      )}
      <EditorContent
        className="noted-focus-body"
        editor={editor}
        style={{
          fontSize: Math.round(fontSize * writing.scale * 10) / 10,
          fontFamily: writing.family,
          lineHeight: 1.65,
        }}
      />
      <Dialog open={linkOpen} onOpenChange={setLinkOpen}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            if (appliedLink.current) {
              event.preventDefault();
              editor.view.focus();
              editor.commands.focus();
            } else onLinkClose(event, linkTrigger.current);
          }}
        >
          <DialogHeader>
            <DialogTitle>Hyperlink</DialogTitle>
            <DialogDescription>
              Use an https, http or mailto URL. Clear it to remove the link.
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Link URL"
            inputMode="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <Button
            onClick={() => {
              const href = url.trim();
              if (!href) editor.commands.unsetLink();
              else if (/^(https?:\/\/|mailto:)/i.test(href)) editor.commands.setLink({ href });
              else return;
              appliedLink.current = true;
              setLinkOpen(false);
            }}
          >
            Apply link
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
});

export function RichEditorToolbar({
  editor,
  mobile,
  menuContainer,
  fontControl,
  onFormat,
  onLink,
}: {
  editor: Editor;
  mobile: boolean;
  menuContainer: HTMLElement | null;
  fontControl: ReactNode;
  onFormat(): void;
  onLink(trigger: HTMLButtonElement): void;
}) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e?.isActive('bold'),
      italic: e?.isActive('italic'),
      underline: e?.isActive('underline'),
      strike: e?.isActive('strike'),
      highlight: e?.isActive('highlight'),
      tasks: e?.isActive('taskList'),
      bullets: e?.isActive('bulletList'),
      numbers: e?.isActive('orderedList'),
      quote: e?.isActive('blockquote'),
      code: e?.isActive('codeBlock'),
      link: e?.isActive('link'),
      table: e?.isActive('table'),
      h1: e?.isActive('heading', { level: 1 }),
      h2: e?.isActive('heading', { level: 2 }),
      h3: e?.isActive('heading', { level: 3 }),
      undo: e?.can().undo(),
      redo: e?.can().redo(),
    }),
  });
  const format = (run: () => unknown) => {
    run();
    if (mobile) onFormat();
    else editor.commands.focus();
  };
  const action = (
    label: string,
    icon: ReactNode,
    onClick: React.ComponentProps<'button'>['onClick'],
    pressed?: boolean,
    disabled = false,
  ) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          disabled={disabled}
          aria-label={label}
          aria-pressed={pressed}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClick}
          className={cn(
            'noted-format-button text-muted-foreground hover:text-foreground',
            pressed && 'bg-primary/12 text-primary hover:bg-primary/18 hover:text-primary',
          )}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
  const styleLabel = state?.h1
    ? 'Heading 1'
    : state?.h2
      ? 'Heading 2'
      : state?.h3
        ? 'Heading 3'
        : 'Normal text';
  return (
    <div
      className="noted-formatting"
      role="toolbar"
      aria-label="Text formatting"
      onKeyDown={(event) => {
        if (
          !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        const buttons = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
        ];
        const current = buttons.indexOf(event.target as HTMLButtonElement);
        if (current < 0) return;
        event.preventDefault();
        const next = {
          ArrowLeft: (current - 1 + buttons.length) % buttons.length,
          ArrowRight: (current + 1) % buttons.length,
          Home: 0,
          End: buttons.length - 1,
        }[event.key]!;
        buttons[next]?.focus();
      }}
    >
      <div className="noted-format-group" role="group" aria-label="Text style and font">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Text style"
              onMouseDown={(e) => e.preventDefault()}
              className="noted-format-select"
            >
              <span>{styleLabel}</span>
              <ChevronDown className="size-3.5 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" container={menuContainer}>
            <DropdownMenuItem onSelect={() => format(() => editor.commands.setParagraph())}>
              <Pilcrow /> Normal text
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => format(() => editor.commands.toggleHeading({ level: 1 }))}
            >
              <Heading1 /> Heading 1
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => format(() => editor.commands.toggleHeading({ level: 2 }))}
            >
              <Heading2 /> Heading 2
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => format(() => editor.commands.toggleHeading({ level: 3 }))}
            >
              <Heading3 /> Heading 3
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {fontControl}
      </div>
      <div className="noted-format-group" role="group" aria-label="Emphasis">
        {action(
          `Bold (${modKey}+B)`,
          <Bold />,
          () => format(() => editor.commands.toggleBold()),
          state?.bold,
        )}
        {action(
          `Italic (${modKey}+I)`,
          <Italic />,
          () => format(() => editor.commands.toggleItalic()),
          state?.italic,
        )}
        {action(
          `Underline (${modKey}+U)`,
          <UnderlineIcon />,
          () => format(() => editor.commands.toggleUnderline()),
          state?.underline,
        )}
      </div>
      <div
        className="noted-format-group"
        role="group"
        aria-label={mobile ? 'Lists' : 'Lists and links'}
      >
        {action(
          'Bullet list',
          <List />,
          () => format(() => editor.commands.toggleBulletList()),
          state?.bullets,
        )}
        {action(
          'Numbered list',
          <ListOrdered />,
          () => format(() => editor.commands.toggleOrderedList()),
          state?.numbers,
        )}
        {action(
          'Checklist',
          <ListTodo />,
          () => format(() => editor.commands.toggleTaskList()),
          state?.tasks,
        )}
        {!mobile &&
          action('Hyperlink', <LinkIcon />, (event) => onLink(event.currentTarget), state?.link)}
      </div>
      <div className="noted-format-group" role="group" aria-label="Additional formatting">
        <DropdownMenu modal={false}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="More formatting"
                  onMouseDown={(e) => e.preventDefault()}
                  className={cn(
                    'noted-format-button text-muted-foreground hover:text-foreground',
                    (state?.strike ||
                      state?.highlight ||
                      state?.quote ||
                      state?.code ||
                      state?.table) &&
                      'bg-primary/12 text-primary',
                  )}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>More formatting</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start" className="min-w-48" container={menuContainer}>
            <DropdownMenuCheckboxItem
              checked={state?.strike}
              onSelect={() => format(() => editor.commands.toggleStrike())}
            >
              <Strikethrough /> Strikethrough
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={state?.highlight}
              onSelect={() => format(() => editor.commands.toggleHighlight())}
            >
              <Highlighter /> Highlight
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => format(() => editor.commands.toggleBlockquote())}>
              <Quote /> Quote
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => format(() => editor.commands.toggleCodeBlock())}>
              <SquareCode /> Code block
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                format(() => editor.commands.insertTable({ rows: 3, cols: 3, withHeaderRow: true }))
              }
            >
              <Table2 /> Table
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => format(() => editor.commands.setHorizontalRule())}>
              <Minus /> Divider
            </DropdownMenuItem>
            {state?.tasks && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => format(() => moveTask(editor, -1))}>
                  <ArrowUp /> Move list item up
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => format(() => moveTask(editor, 1))}>
                  <ArrowDown /> Move list item down
                </DropdownMenuItem>
              </>
            )}
            {state?.table && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                  Table
                </DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => format(() => editor.commands.addRowAfter())}>
                  <Rows3 /> Add row
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => format(() => editor.commands.addColumnAfter())}>
                  <Columns3 /> Add column
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => format(() => editor.commands.deleteTable())}
                >
                  <Trash2 /> Delete table
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="noted-format-group" role="group" aria-label="Editing history">
        {action(
          'Undo',
          <Undo2 />,
          () => format(() => editor.commands.undo()),
          undefined,
          !state?.undo,
        )}
        {action(
          'Redo',
          <Redo2 />,
          () => format(() => editor.commands.redo()),
          undefined,
          !state?.redo,
        )}
      </div>
    </div>
  );
}
