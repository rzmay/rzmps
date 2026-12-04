<script setup>
import { ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { observePreviewMedia, previewMediaTTL } from 'examples/utils/previewMedia.js';

const props = defineProps({ id: String, label: String, width: Number, height: Number });
const figure = ref(null);
const video = ref(null);
const media = ref(null);
const reduced = ref(true);
const visible = ref(false);
const good = ref(null);
let stop, preference;
const rejected = new Map();
const isRejected = source => {
  if ((rejected.get(source) ?? 0) > Date.now()) return true;
  rejected.delete(source);
  return false;
};
const play = () => video.value?.play().catch(() => {});
const motionChange = () => {
  reduced.value = preference.matches;
  if (reduced.value) video.value?.pause();
  else if (visible.value) play();
};
const accept = async candidate => {
  while (candidate && isRejected(candidate.video)) candidate = candidate.previous;
  if (!candidate && good.value && !isRejected(good.value.video)) candidate = good.value;
  if (candidate?.video === media.value?.video && candidate?.poster === media.value?.poster) return;
  media.value = candidate;
  await nextTick();
  if (!reduced.value && visible.value) play();
};
const mediaError = () => {
  if (!media.value) return;
  rejected.set(media.value.video, Date.now() + previewMediaTTL);
  accept(good.value && !isRejected(good.value.video) ? good.value : media.value.previous);
};
const start = () => {
  stop?.();
  media.value = null;
  good.value = null;
  rejected.clear();
  stop = observePreviewMedia(figure.value, props.id, accept, active => {
    visible.value = active;
    if (!active) video.value?.pause();
    else if (!reduced.value) play();
  });
};
watch(() => props.id, start);
onMounted(() => {
  preference = matchMedia('(prefers-reduced-motion: reduce)');
  reduced.value = preference.matches;
  preference.addEventListener('change', motionChange);
  start();
});
onBeforeUnmount(() => {
  stop?.();
  preference?.removeEventListener('change', motionChange);
});
</script>

<template>
  <figure ref="figure" class="example-preview">
    <video
      v-if="media"
      ref="video"
      :src="media.video"
      :poster="media.poster"
      :width="media.width || width"
      :height="media.height || height"
      :aria-label="label"
      :autoplay="!reduced && visible"
      muted
      loop
      playsinline
      controls
      preload="none"
      @error="mediaError"
      @loadeddata="good = media"
    />
    <div
      v-else
      class="example-preview-placeholder"
      :style="{ aspectRatio: `${width || 16}/${height || 9}` }"
      role="status"
    >
      Video preview unavailable. Try the live demo above.
    </div>
  </figure>
</template>

<style scoped>
video,
.example-preview-placeholder {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}
.example-preview-placeholder {
  display: grid;
  place-items: center;
  padding: 1rem;
  font-size: 0.875rem;
  color: var(--vp-c-text-2);
}
</style>
