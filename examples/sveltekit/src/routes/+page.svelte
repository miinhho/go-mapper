<script lang="ts">
  import type { PageProps } from "./$types";
  import "./styles.css";

  let { data }: PageProps = $props();
</script>

<svelte:head>
  <title>Coffee menu</title>
</svelte:head>

<main>
  <h1>Coffee menu</h1>
  <form method="GET" role="search">
    <input type="search" name="q" aria-label="Drink name" value={data.query} />
    <button>Search</button>
  </form>
  {#if data.products.length}
    <ul>
      {#each data.products as product (product.id)}
        <li>
          <span>{product.name}</span>
          <span>${(product.cents / 100).toFixed(2)}</span>
        </li>
      {/each}
    </ul>
  {:else}
    <p>No drinks found.</p>
  {/if}
</main>
