<script lang="ts">
  import CheckIcon from '../lib/icons/CheckIcon.svelte';
  const rows = [
    { stmt: '`requires amount > 0` holds for every call.', label: 'Details for: requires amount greater than 0' },
    { stmt: '`ensures Cents == old(Cents) + amount` holds for every call.', label: 'Details for: ensures Cents equals old Cents plus amount' },
    { stmt: '`ensures Cents: this.Total() == old(this.Total())` is unchanged across the transfer.', label: 'Details for: ensures total unchanged across transfer' },
  ];
  let open = $state<Record<number, boolean>>({});
</script>

<ul class="proof-list">
  {#each rows as row, i (i)}
    <li class="proof-row">
      <button type="button" class="tick" style="position:static" aria-expanded={!!open[i]} aria-label={row.label} onclick={() => (open[i] = !open[i])}>
        <CheckIcon size={16} strokeWidth={2.5} />
      </button>
      <div>
        <p class="proof-stmt">{row.stmt}</p>
        {#if open[i]}<p class="proof-detail">Checked by Rattle on the generated .rt · stamped 2026-12-20</p>{/if}
      </div>
    </li>
  {/each}
</ul>
