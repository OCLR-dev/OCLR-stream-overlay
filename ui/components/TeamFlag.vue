<script setup lang="ts">
import { computed, ref, watch } from 'vue';

const props = defineProps<{ name: string; src?: string | null; decorative?: boolean }>();
const failed = ref(false);
watch(() => props.src, () => { failed.value = false; });

const monogram = computed(() => Array.from(props.name.trim()).slice(0, 2).join('').toLocaleUpperCase() || '?');
const showImage = computed(() => Boolean(props.src) && !failed.value);
</script>

<template>
  <figure class="team-flag" :class="{ 'has-image': showImage }" :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : `${name}${showImage ? '（队旗）' : '（首字标识）'}`"
    :aria-hidden="decorative || undefined">
    <span class="team-flag-frame">
      <img v-if="showImage" class="team-flag-img" :src="src!" alt="" decoding="async" @error="failed = true" />
      <span v-else class="team-flag-monogram" aria-hidden="true">{{ monogram }}</span>
    </span>
  </figure>
</template>
