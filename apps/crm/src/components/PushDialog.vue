<script setup lang="ts">
import type { PushPrefs } from '~/composables/usePush'
import { Button } from '@brillex/shared/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@brillex/shared/components/ui/dialog'
import { toast } from 'vue-sonner'

/** Уведомления на телефон: включить на этом устройстве, выбрать темы и тихие часы. */
const open = defineModel<boolean>('open', { default: false })
const session = useSessionStore()
const { state, busy, prefs, load, enable, disable, savePrefs } = usePush()

const KINDS = [
  { id: 'lead', title: 'Заявки и сообщения клиентов', prod: false },
  { id: 'chat', title: 'Клиент ждёт ответа, бот не справился', prod: false },
  { id: 'ready', title: 'Заказ готов', prod: false },
  { id: 'task', title: 'Задачи и напоминания', prod: false },
  { id: 'mail', title: 'Новые письма', prod: false },
  { id: 'system', title: 'Остальное по сделкам и складу', prod: true },
]
const kinds = computed(() => KINDS.filter(k => !session.isProd || k.prod))
const quiet = computed(() => Boolean(prefs.value && prefs.value.quiet_from !== prefs.value.quiet_to))
const HOURS = Array.from({ length: 24 }, (_, h) => h)
const hour = (h: number) => `${String(h).padStart(2, '0')}:00`

watch(open, value => value && load(), { immediate: true })

async function act(fn: () => Promise<unknown>, done?: string) {
  try {
    await fn()
    if (done)
      toast.success(done)
  }
  catch (e) {
    toast.error((e as Error).message)
  }
}

const patch = (part: Partial<PushPrefs>) => act(() => savePrefs({ ...prefs.value!, ...part }))
function toggleKind(id: string) {
  const list = prefs.value!.kinds
  patch({ kinds: list.includes(id) ? list.filter(k => k !== id) : [...list, id] })
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[90dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Уведомления на телефон</DialogTitle>
        <DialogDescription>Приходят со звуком, даже когда CRM закрыта. Имена клиентов и суммы на экране не показываем.</DialogDescription>
      </DialogHeader>

      <p v-if="state === 'loading'" class="py-4 text-sm text-muted-foreground">
        Проверяем…
      </p>
      <div v-else-if="state === 'install'" class="space-y-2 rounded-xl bg-muted p-4 text-sm">
        <p class="font-semibold">
          На iPhone сначала добавьте CRM на экран «Домой»
        </p>
        <ol class="list-decimal space-y-1 pl-5">
          <li>Откройте crm.brillex.kz в Safari</li>
          <li>Нажмите «Поделиться», затем «На экран Домой»</li>
          <li>Откройте CRM через новую иконку и вернитесь сюда</li>
        </ol>
      </div>
      <p v-else-if="state === 'unsupported'" class="rounded-xl bg-muted p-4 text-sm">
        Этот браузер не умеет показывать уведомления. На Android откройте CRM в Chrome, на iPhone нужна iOS 16.4 или новее.
      </p>
      <p v-else-if="state === 'denied'" class="rounded-xl bg-muted p-4 text-sm">
        Уведомления запрещены в настройках телефона. Откройте настройки, найдите CRM, разрешите уведомления и вернитесь сюда.
      </p>
      <div v-else-if="state === 'error'" class="space-y-3 rounded-xl bg-muted p-4 text-sm">
        <p>Не получилось связаться с сервером.</p>
        <Button size="sm" variant="outline" @click="load">
          Повторить
        </Button>
      </div>

      <template v-else>
        <Button v-if="state === 'off'" size="lg" class="w-full" :disabled="busy" @click="act(enable)">
          {{ busy ? 'Подключаем…' : 'Включить уведомления' }}
        </Button>
        <div v-else class="flex items-center justify-between gap-3 rounded-xl bg-muted p-3 text-sm">
          <span class="font-semibold">Включены на этом устройстве</span>
          <Button size="sm" variant="outline" :disabled="busy" @click="act(disable, 'Уведомления выключены')">
            Выключить
          </Button>
        </div>

        <fieldset v-if="prefs && state === 'on'" class="space-y-1" :disabled="busy">
          <legend class="mb-1 text-sm font-semibold">
            О чём сообщать
          </legend>
          <label v-for="k in kinds" :key="k.id" class="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" class="size-5 shrink-0 accent-primary" :checked="prefs.kinds.includes(k.id)" @change="toggleKind(k.id)">
            {{ k.title }}
          </label>
        </fieldset>

        <fieldset v-if="prefs && state === 'on'" class="space-y-2 border-t pt-3" :disabled="busy">
          <label class="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold">
            <input type="checkbox" class="size-5 shrink-0 accent-primary" :checked="quiet" @change="patch(quiet ? { quiet_from: 0, quiet_to: 0 } : { quiet_from: 21, quiet_to: 8 })">
            Тихие часы
          </label>
          <div v-if="quiet" class="flex items-center gap-2 text-sm">
            с
            <select class="h-11 rounded-lg border bg-background px-3 text-base" aria-label="Начало тихих часов" :value="prefs.quiet_from" @change="patch({ quiet_from: Number(($event.target as HTMLSelectElement).value) })">
              <option v-for="h in HOURS" :key="h" :value="h" :disabled="h === prefs.quiet_to">
                {{ hour(h) }}
              </option>
            </select>
            до
            <select class="h-11 rounded-lg border bg-background px-3 text-base" aria-label="Конец тихих часов" :value="prefs.quiet_to" @change="patch({ quiet_to: Number(($event.target as HTMLSelectElement).value) })">
              <option v-for="h in HOURS" :key="h" :value="h" :disabled="h === prefs.quiet_from">
                {{ hour(h) }}
              </option>
            </select>
          </div>
          <p class="text-xs text-muted-foreground">
            Время Алматы. В тихие часы телефон молчит, а уведомление остаётся в колокольчике CRM.
          </p>
        </fieldset>
      </template>
    </DialogContent>
  </Dialog>
</template>
