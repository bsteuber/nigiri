<script lang="ts">
  let {
    color,
    size = 'md',
    print = false,
  }: {
    color: 'black' | 'white';
    size?: 'sm' | 'md';
    print?: boolean;
  } = $props();

  const uid = $props.id();
  const px = $derived(size === 'sm' ? 12 : 15);
  const gradId = $derived(`gs-${color}-${uid}`);
</script>

<svg
  class="go-stone"
  class:screen-stone={!print}
  class:print-stone={print}
  width={px}
  height={px}
  viewBox="0 0 16 16"
  aria-hidden="true"
  focusable="false"
>
  {#if print}
    {#if color === 'white'}
      <circle cx="8" cy="8" r="6.4" fill="#ffffff" stroke="#111111" stroke-width="1.35" />
    {:else}
      <circle cx="8" cy="8" r="6.8" fill="#111111" />
    {/if}
  {:else if color === 'black'}
    <defs>
      <radialGradient id={gradId} cx="35%" cy="30%" r="68%">
        <stop offset="0%" stop-color="#52525b" />
        <stop offset="48%" stop-color="#27272a" />
        <stop offset="100%" stop-color="#09090b" />
      </radialGradient>
    </defs>
    <circle cx="8" cy="8" r="6.8" fill={`url(#${gradId})`} stroke="#18181b" stroke-width="0.6" />
    <ellipse
      cx="5.8"
      cy="5.3"
      rx="2.1"
      ry="1.25"
      transform="rotate(-32 5.8 5.3)"
      fill="#ffffff"
      opacity="0.22"
    />
  {:else}
    <defs>
      <radialGradient id={gradId} cx="34%" cy="28%" r="70%">
        <stop offset="0%" stop-color="#ffffff" />
        <stop offset="65%" stop-color="#faf8f3" />
        <stop offset="100%" stop-color="#e5e0d5" />
      </radialGradient>
    </defs>
    <circle cx="8" cy="8" r="6.5" fill={`url(#${gradId})`} stroke="#a39c8e" stroke-width="1" />
    <ellipse
      cx="5.9"
      cy="5.2"
      rx="2.2"
      ry="1.2"
      transform="rotate(-30 5.9 5.2)"
      fill="#ffffff"
      opacity="0.78"
    />
  {/if}
</svg>

<style>
  .go-stone {
    display: inline-block;
    vertical-align: -0.15em;
    flex-shrink: 0;
  }
  .screen-stone {
    filter: drop-shadow(0 0.75px 0.9px rgba(24, 24, 27, 0.22));
  }
</style>
