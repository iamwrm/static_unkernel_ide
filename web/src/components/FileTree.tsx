import React, { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { FileNode } from "../runtime/workspace-fs";

interface FileTreeProps {
  nodes: FileNode[];
  activePath: string | null;
  isPersistent: boolean;
  onSelect: (path: string) => void;
  onCreateFile: (path: string) => void;
  onCreateFolder: (path: string) => void;
  onDelete: (path: string) => void;
  onRefresh: () => void;
}

function fileIcon(name: string) {
  if (
    name.endsWith(".c") ||
    name.endsWith(".h") ||
    name.endsWith(".cpp") ||
    name.endsWith(".lean") ||
    name.endsWith(".sh") ||
    name.endsWith(".ts") ||
    name.endsWith(".js")
  ) {
    return <FileCode2 size={14} className="tree-icon code" />;
  }
  return <FileText size={14} className="tree-icon" />;
}

interface TreeRowProps {
  node: FileNode;
  depth: number;
  activePath: string | null;
  onSelect: (path: string) => void;
  onDelete: (path: string) => void;
}

const TreeRow: React.FC<TreeRowProps> = ({
  node,
  depth,
  activePath,
  onSelect,
  onDelete,
}) => {
  const [expanded, setExpanded] = useState(true);
  const isActive = node.type === "file" && node.path === activePath;

  return (
    <div>
      <div
        className={`tree-row ${isActive ? "active" : ""}`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        onClick={() => {
          if (node.type === "dir") {
            setExpanded((e) => !e);
          } else {
            onSelect(node.path);
          }
        }}
      >
        <span className="tree-chevron">
          {node.type === "dir" ? (
            expanded ? (
              <ChevronDown size={13} />
            ) : (
              <ChevronRight size={13} />
            )
          ) : (
            <span style={{ width: 13, display: "inline-block" }} />
          )}
        </span>
        {node.type === "dir" ? (
          expanded ? (
            <FolderOpen size={14} className="tree-icon folder" />
          ) : (
            <Folder size={14} className="tree-icon folder" />
          )
        ) : (
          fileIcon(node.name)
        )}
        <span className="tree-label" title={node.path}>
          {node.name}
        </span>
        <button
          className="tree-delete-btn"
          title={`Delete ${node.path}`}
          onClick={(e) => {
            e.stopPropagation();
            if (window.confirm(`Delete '${node.path}'?`)) {
              onDelete(node.path);
            }
          }}
        >
          <Trash2 size={12} />
        </button>
      </div>
      {node.type === "dir" && expanded && node.children && (
        <div>
          {node.children.map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              activePath={activePath}
              onSelect={onSelect}
              onDelete={onDelete}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const FileTree: React.FC<FileTreeProps> = ({
  nodes,
  activePath,
  isPersistent,
  onSelect,
  onCreateFile,
  onCreateFolder,
  onDelete,
  onRefresh,
}) => {
  const [creating, setCreating] = useState<"file" | "folder" | null>(null);
  const [newName, setNewName] = useState("");

  const submitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newName.trim().replace(/^\/+/, "");
    if (!cleaned) {
      setCreating(null);
      return;
    }
    if (creating === "file") {
      onCreateFile(cleaned);
    } else if (creating === "folder") {
      onCreateFolder(cleaned);
    }
    setNewName("");
    setCreating(null);
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <span className="sidebar-title">WORKSPACE (/work)</span>
        <div className="sidebar-actions">
          <button
            className="icon-btn"
            title="New File"
            onClick={() => {
              setCreating("file");
              setNewName("");
            }}
          >
            <FilePlus size={14} />
          </button>
          <button
            className="icon-btn"
            title="New Folder"
            onClick={() => {
              setCreating("folder");
              setNewName("");
            }}
          >
            <FolderPlus size={14} />
          </button>
          <button className="icon-btn" title="Refresh" onClick={onRefresh}>
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {creating && (
        <form className="tree-create-form" onSubmit={submitCreate}>
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onBlur={() => setCreating(null)}
            placeholder={
              creating === "file" ? "e.g. main.c or src/foo.lean" : "folder name"
            }
          />
        </form>
      )}

      <div className="tree-list">
        {nodes.length === 0 ? (
          <div className="tree-empty">No files in /work</div>
        ) : (
          nodes.map((node) => (
            <TreeRow
              key={node.path}
              node={node}
              depth={0}
              activePath={activePath}
              onSelect={onSelect}
              onDelete={onDelete}
            />
          ))
        )}
      </div>

      <div className="sidebar-footer">
        <span className={`pill ${isPersistent ? "ok" : "warn"}`}>
          {isPersistent ? "OPFS Persistent" : "In-Memory"}
        </span>
      </div>
    </aside>
  );
};
