<script lang="ts">
  import MenuIcon from '../lib/icons/MenuIcon.svelte';
  import XIcon from '../lib/icons/XIcon.svelte';
  /**
   * Mobile nav island (E06-S02 AC4): hydrated only at <=1024px via
   * `client:media` in Nav.astro. Owns the burger and toggles the sheet
   * (#mobile-sheet, server-rendered by MobileSheet.astro in Base so the
   * sheet is not a DOM descendant of the nav pill). Exit is animatable:
   * the sheet gets .sheet-exit for 120ms before `hidden` is restored.
   */
  let open = $state(false);
  let closing = $state(false);
  let burgerEl = $state<HTMLButtonElement | null>(null);
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const sheet = () => document.getElementById('mobile-sheet');

  function close(returnFocus = false) {
    const el = sheet();
    if (!el || el.hidden || closing) return;
    closing = true;
    el.classList.add('sheet-exit');
    el.classList.remove('animate-sheet-in');
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      el.hidden = true;
      el.classList.remove('sheet-exit');
      closing = false;
      open = false;
    }, 150);
    if (returnFocus) burgerEl?.focus();
  }
  function toggle() {
    const el = sheet();
    if (!el) return;
    if (open) { close(); return; }
    clearTimeout(closeTimer);
    closing = false;
    el.classList.remove('sheet-exit');
    el.classList.add('animate-sheet-in');
    el.hidden = false;
    open = true;
    el.querySelector<HTMLElement>('a[href]')?.focus();
  }
  function onKeydown(e: KeyboardEvent) {
    const el = sheet();
    if (!el || el.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
      return;
    }
    if (e.key === 'Tab') {
      const focusable = [...el.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }
  $effect(() => {
    document.addEventListener('keydown', onKeydown);
    const el = sheet();
    const onSheetClick = (e: Event) => {
      if ((e.target as HTMLElement).closest('a')) close();
    };
    el?.addEventListener('click', onSheetClick);
    return () => {
      document.removeEventListener('keydown', onKeydown);
      el?.removeEventListener('click', onSheetClick);
      clearTimeout(closeTimer);
    };
  });
</script>

<span class="sm:hidden">
  <button
    type="button"
    bind:this={burgerEl}
    aria-label={open && !closing ? 'Close menu' : 'Open menu'}
    aria-expanded={open && !closing}
    aria-controls="mobile-sheet"
    onclick={toggle}
    class="inline-flex size-11 items-center justify-center rounded-sm border border-line-strong bg-fill-rest font-sans text-ink-200 transition-colors duration-150 hover:bg-fill-hover hover:text-ink-100 active:bg-fill-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
  >
    {#if open && !closing}<XIcon size={20} strokeWidth={1.75} />{:else}<MenuIcon size={20} strokeWidth={1.75} />{/if}
  </button>
</span>
