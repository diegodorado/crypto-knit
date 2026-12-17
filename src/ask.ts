// A yes/no prompt in the app's own style (like "Clear the canvas?"), centered over whatever is
// open, in place of the browser's confirm(). Enter or the button confirms; Escape, Cancel or a
// click outside it cancels.
import { escapeHtml as esc } from './util.ts'

export interface AskOptions {
  title: string
  text?: string
  /** The confirming button's label, e.g. "Delete". */
  ok: string
}

/** A prompt is open: what's under it doesn't take keys. */
export const asking = () => document.querySelector('.modal.ask') !== null

export function ask({ title, text, ok }: AskOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const modal = document.createElement('div')
    modal.className = 'modal ask'
    modal.innerHTML = `<div class="dialog" role="alertdialog" aria-labelledby="askTitle">
        <h2 id="askTitle">${esc(title)}</h2>
        ${text ? `<p class="hint">${esc(text)}</p>` : ''}
        <div class="actions"><button data-answer="no">Cancel</button><button data-answer="yes" class="primary">${esc(ok)}</button></div>
      </div>`
    const before = document.activeElement as HTMLElement | null
    const done = (answer: boolean) => {
      document.removeEventListener('keydown', onKey, true)
      modal.remove()
      before?.focus()
      resolve(answer)
    }
    // first, and only this: the views' own Escape (close the page) must not run under a prompt
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return
      e.preventDefault()
      e.stopImmediatePropagation()
      // Enter answers with the button that has the focus (Tab moves it to Cancel)
      done(e.key === 'Enter' && (document.activeElement as HTMLElement | null)?.dataset.answer !== 'no')
    }
    modal.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-answer]')
      if (b) done(b.dataset.answer === 'yes')
      else if (e.target === modal) done(false)
    })
    document.addEventListener('keydown', onKey, true)
    document.body.append(modal)
    modal.querySelector<HTMLButtonElement>('[data-answer=yes]')!.focus()
  })
}
