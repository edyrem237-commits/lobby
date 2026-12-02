// Tiny Tiptap mark so paper text can store a font-family without an extra npm package.
import { Mark, mergeAttributes } from '@tiptap/core';

export const FontFamily = Mark.create({
  name: 'fontFamily',
  addOptions() {
    return { HTMLAttributes: {} };
  },
  addAttributes() {
    return {
      font: {
        default: null,
        parseHTML: (el) => el.style.fontFamily || null,
        renderHTML: (attrs) => (attrs.font ? { style: `font-family: ${attrs.font}` } : {}),
      },
    };
  },
  parseHTML() {
    return [{ style: 'font-family' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0];
  },
  addCommands() {
    return {
      setFontFamily: (font) => ({ commands }) => commands.setMark(this.name, { font }),
      unsetFontFamily: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});
