<script setup lang="ts">
import "./styles.css";

useHead({ title: "Coffee menu" });
const search = ref("");
const query = ref("");
const { data: products, error } = await useFetch("/api/products", { query: { q: query } });
</script>

<template>
  <main>
    <h1>Coffee menu</h1>
    <form role="search" @submit.prevent="query = search">
      <input v-model="search" type="search" aria-label="Drink name" />
      <button>Search</button>
    </form>
    <p v-if="error">Could not load the menu.</p>
    <ul v-else-if="products?.length">
      <li v-for="product in products" :key="product.id">
        <span>{{ product.name }}</span>
        <span>${{ (product.cents / 100).toFixed(2) }}</span>
      </li>
    </ul>
    <p v-else>No drinks found.</p>
  </main>
</template>
