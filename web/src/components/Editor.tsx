import React, { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";
import { Play, Save } from "lucide-react";

// Configure Monaco web workers locally (no CDN) so COEP/offline works seamlessly
import editorWorker from "monaco-editor/editor/editor.worker.js?worker";

if (typeof self !== "undefined") {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (self as any).MonacoEnvironment = {
    getWorker() {
      return new editorWorker();
    },
  };
}

let leanRegistered = false;
function ensureLeanLanguage() {
  if (leanRegistered) return;
  leanRegistered = true;
  monaco.languages.register({ id: "lean4", extensions: [".lean"] });
  monaco.languages.setMonarchTokensProvider("lean4", {
    keywords: [
      "theorem",
      "lemma",
      "def",
      "definition",
      "inductive",
      "structure",
      "class",
      "instance",
      "where",
      "by",
      "have",
      "show",
      "from",
      "let",
      "in",
      "fun",
      "match",
      "with",
      "if",
      "then",
      "else",
      "import",
      "open",
      "namespace",
      "end",
      "section",
      "variable",
      "example",
      "sorry",
      "rfl",
      "simp",
      "rw",
      "exact",
      "apply",
      "intro",
      "cases",
      "induction",
      "#eval",
      "#check",
      "#print",
    ],
    tokenizer: {
      root: [
        [/--.*$/, "comment"],
        [/\/-/, "comment", "@comment"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/#[a-zA-Z_]\w*/, "keyword"],
        [
          /[a-zA-Z_]\w*/,
          {
            cases: {
              "@keywords": "keyword",
              "@default": "identifier",
            },
          },
        ],
        [/\d+/, "number"],
        [/[∀∃→↔λ:=<>+\-*/]/, "operator"],
      ],
      comment: [
        [/[^/-]+/, "comment"],
        [/-\//, "comment", "@pop"],
        [/[/-]/, "comment"],
      ],
    },
  });
}

function detectLanguage(path: string | null): string {
  if (!path) return "plaintext";
  if (path.endsWith(".c") || path.endsWith(".h")) return "c";
  if (path.endsWith(".cpp") || path.endsWith(".cc") || path.endsWith(".hpp"))
    return "cpp";
  if (path.endsWith(".lean")) return "lean4";
  if (path.endsWith(".md")) return "markdown";
  if (path.endsWith(".json")) return "json";
  if (path.endsWith(".sh")) return "shell";
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".ts") || path.endsWith(".tsx")) return "typescript";
  if (path.endsWith(".js") || path.endsWith(".jsx")) return "javascript";
  return "plaintext";
}

interface EditorProps {
  filePath: string | null;
  content: string;
  dirty: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  onRunFile?: (path: string) => void;
}

export const Editor: React.FC<EditorProps> = ({
  filePath,
  content,
  dirty,
  onChange,
  onSave,
  onRunFile,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const suppressRef = useRef(false);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    ensureLeanLanguage();
    if (!containerRef.current) return;

    const editor = monaco.editor.create(containerRef.current, {
      value: content,
      language: detectLanguage(filePath),
      theme: "vs-dark",
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 14,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      tabSize: 2,
      scrollBeyondLastLine: false,
      padding: { top: 10 },
    });

    editor.onDidChangeModelContent(() => {
      if (suppressRef.current) return;
      onChangeRef.current(editor.getValue());
    });

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRef.current();
    });

    editorRef.current = editor;
    return () => {
      editor.dispose();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const model = editor.getModel();
    if (model) {
      monaco.editor.setModelLanguage(model, detectLanguage(filePath));
      if (editor.getValue() !== content) {
        suppressRef.current = true;
        editor.setValue(content);
        suppressRef.current = false;
      }
    }
  }, [filePath, content]);

  const canRun =
    Boolean(filePath) &&
    (filePath!.endsWith(".c") ||
      filePath!.endsWith(".cpp") ||
      filePath!.endsWith(".lean") ||
      filePath!.endsWith(".sh"));

  return (
    <section className="editor-pane">
      <div className="pane-header">
        <div className="editor-tab">
          <span className="editor-filename">
            {filePath ? `/work/${filePath}` : "No file selected"}
          </span>
          {dirty && <span className="dirty-dot" title="Unsaved changes" />}
        </div>
        <div className="pane-actions">
          {canRun && onRunFile && filePath && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => {
                onSave();
                onRunFile(filePath);
              }}
              title="Save and run in Linux terminal"
            >
              <Play size={13} />
              Run
            </button>
          )}
          <button
            className="btn btn-sm"
            onClick={onSave}
            disabled={!filePath || !dirty}
            title="Save to OPFS /work (Ctrl+S)"
          >
            <Save size={13} />
            Save
          </button>
        </div>
      </div>
      <div className="editor-container" ref={containerRef} />
    </section>
  );
};
