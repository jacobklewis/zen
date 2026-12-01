import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { Crepe } from "@milkdown/crepe";
import { editorViewCtx } from "@milkdown/kit/core";
import type { DocumentNode } from "../lib/htmlExport/document";

export interface CrepeEditorHandle {
  getMarkdown: () => string;
  getDocument: () => DocumentNode | null;
}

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

      const crepe = new Crepe({
        root: containerRef.current,
        defaultValue,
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
        crepeRef.current = null;
        void crepe.destroy();
      };
      // Re-create the editor whenever defaultValue changes (e.g. opening a
      // different file). Crepe is not designed for live re-hydration.
    }, [defaultValue]);

    return <div ref={containerRef} className="crepe-host" />;
  },
);
