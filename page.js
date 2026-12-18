// The page's small parts: the photo divider, the web viewer loaded on request, the BibTeX copy button.
(function () {
  const compare = document.querySelector('[data-role="compare"]');
  if (compare) {
    const top = compare.querySelector('.compare-top');
    const line = compare.querySelector('.compare-line');
    const range = compare.querySelector('input');
    const set = (v) => {
      top.style.clipPath = `inset(0 ${100 - v}% 0 0)`;
      line.style.left = `${v}%`;
    };
    range.addEventListener('input', () => set(+range.value));
    set(+range.value);
  }

  const embed = document.querySelector('[data-role="embed"]');
  const load = embed && embed.querySelector('[data-role="embed-load"]');
  if (load && embed.dataset.src) {
    load.addEventListener('click', () => {
      const frame = document.createElement('iframe');
      frame.src = embed.dataset.src;
      frame.title = 'Web viewer';
      frame.allow = 'fullscreen';
      frame.loading = 'eager';
      embed.querySelector('.embed-cover').remove();
      embed.appendChild(frame);
    });
  } else if (load) {
    load.disabled = true;
  }

  const copy = document.querySelector('[data-role="copy"]');
  if (copy) {
    copy.addEventListener('click', async () => {
      const text = document.getElementById('bibtex-text').textContent;
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = 'Copied';
      } catch (e) {
        copy.textContent = 'Select and copy';
      }
      setTimeout(() => { copy.textContent = 'Copy'; }, 1600);
    });
  }
})();
