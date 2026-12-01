import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

interface Heading {
  id: string;
  text: string;
  level: number;
  element: HTMLElement;
}

interface HeadingBranch {
  heading: Heading;
  children: HeadingBranch[];
}

export function SectionNavigation({ editorRoot }: { editorRoot: RefObject<HTMLDivElement | null> }) {
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const clickedHeading = useRef<{ id: string; scrollTop: number } | null>(null);

  useEffect(() => {
    const root = editorRoot.current;
    if (!root) return;
    const ids = new WeakMap<HTMLElement, string>();
    let nextId = 0;
    let frame = 0;
    let observedEditor: Element | null = null;
    const resize = new ResizeObserver(() => schedule());

    const update = () => {
      frame = 0;
      // Read semantic headings from the live editor, including unsaved edits.
      // Code block previews and their controls are not document sections.
      const editor = root.querySelector(".crepe-host .ProseMirror");
      const elements = editor ? [...editor.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")]
        .filter((element) => !element.closest(".milkdown-code-block")) : [];
      const next = elements.map((element) => {
        let id = ids.get(element);
        if (!id) { id = `outline-${++nextId}`; ids.set(element, id); }
        return {
          id, element,
          text: element.textContent?.replace(/\s+/g, " ").trim() || "Untitled section",
          level: Number(element.tagName.slice(1)),
        };
      });
      setHeadings((previous) => previous.length === next.length && previous.every((heading, index) =>
        heading.element === next[index].element && heading.text === next[index].text && heading.level === next[index].level,
      ) ? previous : next);

      if (observedEditor !== editor) {
        if (observedEditor) resize.unobserve(observedEditor);
        if (editor) resize.observe(editor);
        observedEditor = editor;
      }
      let active = next[0]?.id ?? null;
      const readingLine = root.getBoundingClientRect().top + 28;
      for (const heading of next) {
        if (heading.element.getBoundingClientRect().top <= readingLine) active = heading.id;
      }
      if (root.scrollTop > 0 && root.scrollHeight - root.clientHeight - root.scrollTop <= 2) {
        active = next[next.length - 1]?.id ?? null;
      }
      const clicked = clickedHeading.current;
      if (clicked && Math.abs(clicked.scrollTop - root.scrollTop) < 1 && next.some((heading) => heading.id === clicked.id)) {
        active = clicked.id;
      } else {
        clickedHeading.current = null;
      }
      setActiveId(active);
    };

    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }

    const mutations = new MutationObserver(schedule);
    mutations.observe(root, { childList: true, subtree: true, characterData: true });
    resize.observe(root);
    root.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      mutations.disconnect();
      resize.disconnect();
      root.removeEventListener("scroll", schedule);
      cancelAnimationFrame(frame);
    };
  }, [editorRoot]);

  const sections = useMemo(() => {
    const roots: HeadingBranch[] = [];
    const stack: HeadingBranch[] = [];
    for (const heading of headings) {
      const branch: HeadingBranch = { heading, children: [] };
      while (stack.length && stack[stack.length - 1].heading.level >= heading.level) stack.pop();
      (stack.length ? stack[stack.length - 1].children : roots).push(branch);
      stack.push(branch);
    }
    return roots;
  }, [headings]);

  function navigate(heading: Heading) {
    const root = editorRoot.current;
    if (!root || !heading.element.isConnected) return;
    const top = root.scrollTop + heading.element.getBoundingClientRect().top - root.getBoundingClientRect().top - 24;
    root.scrollTo({ top: Math.max(0, top), behavior: "instant" });
    clickedHeading.current = { id: heading.id, scrollTop: root.scrollTop };
    setActiveId(heading.id);
  }

  function renderSections(branches: HeadingBranch[]) {
    return <ol className="section-list">{branches.map(({ heading, children }) => (
      <li key={heading.id}>
        <button
          type="button"
          className="section-link"
          aria-current={activeId === heading.id ? "location" : undefined}
          title={heading.text}
          onClick={() => navigate(heading)}
        >{heading.text}</button>
        {children.length > 0 && renderSections(children)}
      </li>
    ))}</ol>;
  }

  return (
    <nav className="section-navigation" aria-label="Document sections">
      {headings.length > 0 ? renderSections(sections) : (
        <p className="sidebar-status">No sections yet. Add headings to navigate this document.</p>
      )}
    </nav>
  );
}
