<script setup lang="ts">
import DefaultTheme from 'vitepress/theme';
import NotFound from './NotFound.vue';

const { Layout } = DefaultTheme;
</script>

<template>
  <Layout>
    <!-- vyzorix.com-style announcement bar, pinned above the nav -->
    <template #layout-top>
      <div class="zx-banner">
        VYZORIX Designer public beta is here.
        <a href="https://www.vyzorix.com" target="_blank" rel="noreferrer"
          >Launch the app →</a
        >
      </div>
    </template>

    <!-- Branded 404 for unknown URLs -->
    <template #not-found>
      <NotFound />
    </template>
  </Layout>
</template>
