<script setup lang="ts">
import type { BotMode, BotProvider, BotSettings } from '~/composables/useBot'
import { cn } from '@brillex/shared/lib/utils'
import { Bot, KeyRound, RefreshCw } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { botApi, MODE_NAME, PROVIDER_NAME } from '~/composables/useBot'

/** Настройки бота — только руководитель: режим, нейросеть и модель, знания компании. */
const props = defineProps<{ settings: BotSettings }>()
const emit = defineEmits<{ saved: [BotSettings] }>()

const MODES: { value: BotMode, hint: string }[] = [
  { value: 'off', hint: 'Бот молчит, переписка только сохраняется' },
  { value: 'suggest', hint: 'Бот готовит ответ, менеджер отправляет его кнопкой' },
  { value: 'auto', hint: 'Бот сам отвечает на простое, сложное передаёт менеджеру' },
]

const form = reactive({
  mode: props.settings.mode,
  provider: props.settings.provider,
  models: { ...props.settings.models },
  knowledge: props.settings.knowledge ?? '',
  takeoverHours: props.settings.takeoverHours,
})
watch(() => props.settings, (s) => {
  Object.assign(form, { mode: s.mode, provider: s.provider, models: { ...s.models }, knowledge: s.knowledge ?? '', takeoverHours: s.takeoverHours })
})

const models = ref<Record<BotProvider, string[]>>({ openai: [], anthropic: [] })
const loadingModels = ref(false)
const saving = ref(false)

async function loadModels(provider: BotProvider) {
  if (!props.settings.keys[provider])
    return
  loadingModels.value = true
  try {
    models.value[provider] = await botApi.models(provider)
  }
  catch (e) {
    toast.error((e as Error).message)
  }
  finally {
    loadingModels.value = false
  }
}
watch(() => form.provider, p => !models.value[p].length && loadModels(p), { immediate: true })

/** В списке всегда есть выбранная модель, даже если её нет в ответе провайдера. */
const modelOptions = computed(() => {
  const list = models.value[form.provider]
  const current = form.models[form.provider]
  return current && !list.includes(current) ? [current, ...list] : list
})

const dirty = computed(() => form.mode !== props.settings.mode
  || form.provider !== props.settings.provider
  || form.models.openai !== props.settings.models.openai
  || form.models.anthropic !== props.settings.models.anthropic
  || form.knowledge !== (props.settings.knowledge ?? '')
  || form.takeoverHours !== props.settings.takeoverHours)

async function save() {
  saving.value = true
  try {
    const s = await botApi.save({ ...form, models: { ...form.models } })
    emit('saved', { ...props.settings, ...s })
    toast.success('Настройки бота сохранены')
  }
  catch (e) {
    toast.error((e as Error).message)
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="space-y-4 rounded-2xl border bg-background p-4">
    <h2 class="flex items-center gap-2 font-bold">
      <Bot class="size-5" /> Настройки бота
    </h2>

    <div class="space-y-1.5">
      <span class="text-xs font-bold text-muted-foreground uppercase">Режим</span>
      <div class="grid gap-2 sm:grid-cols-3">
        <button
          v-for="m in MODES" :key="m.value" type="button"
          :class="cn('rounded-xl border p-3 text-left transition hover:border-foreground/30', form.mode === m.value && 'border-foreground bg-muted')"
          @click="form.mode = m.value"
        >
          <b class="block text-sm">{{ MODE_NAME[m.value] }}</b>
          <small class="text-xs text-muted-foreground">{{ m.hint }}</small>
        </button>
      </div>
    </div>

    <div class="grid gap-3 sm:grid-cols-2">
      <div class="space-y-1.5">
        <span class="text-xs font-bold text-muted-foreground uppercase">Нейросеть</span>
        <div class="flex gap-2">
          <Button
            v-for="p in (['openai', 'anthropic'] as const)" :key="p" type="button"
            :variant="form.provider === p ? 'default' : 'outline'" class="flex-1"
            @click="form.provider = p"
          >
            {{ PROVIDER_NAME[p] }}
          </Button>
        </div>
        <p v-if="!settings.keys[form.provider]" class="flex items-start gap-1.5 text-xs text-warning">
          <KeyRound class="mt-0.5 size-3.5 shrink-0" />
          На сервере нет ключа {{ PROVIDER_NAME[form.provider] }} — бот с ней работать не будет
        </p>
      </div>
      <div class="space-y-1.5">
        <span class="text-xs font-bold text-muted-foreground uppercase">Модель</span>
        <div class="flex gap-2">
          <Select v-model="form.models[form.provider]" :disabled="!modelOptions.length">
            <SelectTrigger class="h-10 w-full min-w-0">
              <SelectValue :placeholder="settings.keys[form.provider] ? 'Выберите модель' : 'Нужен ключ'" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="id in modelOptions" :key="id" :value="id">
                {{ id }}
              </SelectItem>
            </SelectContent>
          </Select>
          <Button type="button" variant="outline" size="icon" class="size-10 shrink-0" :disabled="loadingModels || !settings.keys[form.provider]" title="Обновить список" @click="loadModels(form.provider)">
            <RefreshCw :class="loadingModels && 'animate-spin'" />
          </Button>
        </div>
      </div>
    </div>

    <label class="block space-y-1.5">
      <span class="text-xs font-bold text-muted-foreground uppercase">Знания компании</span>
      <Textarea
        v-model="form.knowledge" rows="10" maxlength="20000" class="text-sm"
        placeholder="Сроки изготовления, виды нанесения и цены на них, минимальный тираж, доставка, оплата, адрес, график работы — всё, что бот может рассказывать клиентам. Цены и остатки товаров бот берёт с сайта сам."
      />
      <small class="text-xs text-muted-foreground">Чего здесь нет, бот не придумывает — передаёт менеджеру.</small>
    </label>

    <label class="flex flex-wrap items-center gap-2 text-sm">
      Если менеджер писал в чат, бот молчит
      <Input v-model.number="form.takeoverHours" type="number" min="0" max="72" class="h-9 w-20" />
      часов
    </label>

    <div class="flex justify-end">
      <Button type="button" :disabled="saving || !dirty" @click="save">
        Сохранить
      </Button>
    </div>
  </section>
</template>
