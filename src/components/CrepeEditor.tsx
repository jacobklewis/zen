import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { Crepe } from "@milkdown/crepe";
import { LanguageDescription, LanguageSupport, StreamLanguage } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { mermaidPreview } from "../lib/mermaid";
import { editorViewCtx } from "@milkdown/kit/core";
import type { DocumentNode } from "../lib/htmlExport/document";

export interface CrepeEditorHandle {
  getMarkdown: () => string;
  getDocument: () => DocumentNode | null;
}

const mermaidLanguage = LanguageDescription.of({
  name: "Mermaid",
  alias: ["mermaid"],
  load: async () => new LanguageSupport(StreamLanguage.define({
    token(stream) { stream.skipToEnd(); return null; },
  })),
});

interface CrepeEditorProps {
  defaultValue: string;
  onChange?: (markdown: string) => void;
}

export const CrepeEditor = forwardRef<CrepeEditorHandle, CrepeEditorProps>(
  function CrepeEditor({ defaultValue, onChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const crepeRef = useRef<Crepe | null>(null);
    const onChangeRef = useRef(onChange);

    useEffect(() => {
      onChangeRef.current = onChange;
    }, [onChange]);

    useImperativeHandle(
      ref,
      () => ({
        getMarkdown: () => crepeRef.current?.getMarkdown() ?? "",
        getDocument: () => {
          const editor = crepeRef.current?.editor;
          if (!editor || editor.status !== "Created") return null;
          return editor.action((ctx) => ctx.get(editorViewCtx).state.doc.toJSON() as DocumentNode);
        },
      }),
      [],
    );

    useEffect(() => {
      if (!containerRef.current) return;

      // Creation/destruction are asynchronous. A separate root prevents a
      // retired instance from remaining editable during a StrictMode remount.
      const mount = document.createElement("div");
      containerRef.current.append(mount);
      const crepe = new Crepe({
        root: mount,
        defaultValue,
        featureConfigs: {
          [Crepe.Feature.CodeMirror]: {
            languages: [...languages, mermaidLanguage],
            renderPreview: mermaidPreview,
            previewOnlyByDefault: true,
            previewToggleText: (previewOnly) => previewOnly ? "Edit" : "View diagram",
          },
        },
      });

      // Milkdown only emits markdownUpdated when the document changes;
      // skipping its first event would miss the user's first edit.
      crepe.on((listener) => {
        listener.markdownUpdated((_ctx, markdown) => {
          // Ignore debounced callbacks from an editor replaced by a reload.
          if (crepeRef.current === crepe) onChangeRef.current?.(markdown);
        });
      });

      crepeRef.current = crepe;
      void crepe.create();

      return () => {
        mount.remove();
        if (crepeRef.current === crepe) crepeRef.current = null;
        void crepe.destroy();
      };
      // Re-create the editor whenever defaultValue changes (e.g. opening a
      // different file). Crepe is not designed for live re-hydration.
    }, [defaultValue]);

    return <div ref={containerRef} className="crepe-host" />;
  },
);
