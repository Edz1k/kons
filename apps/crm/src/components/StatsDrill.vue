<script setup lang="ts">
import type { Drill } from '~/utils/drill'
import { cn } from '@brillex/shared/lib/utils'
import { ChevronLeft } from '@lucide/vue'
import { fdate, money, n } from '~/utils/crm'

/**
 * Расшифровка окошка «Сводки»: какие именно сделки или платежи за цифрой.
 * Сделка открывается поверх (DealSheet по ?deal), список остаётся под ней.
 */
const drill = defineModel<Drill | null>({ default: null })

const route = useRoute()
const router = useRouter()
const crm = useCrmStore()
const tab = ref(0)
watch(drill, () => (tab.value = 0))

const open = computed({ get: () => Boolean(drill.value), set: v => !v && (drill.value = null) })
const current = computed(() => drill.value?.tabs[tab.value] ?? null)

function openDeal(id: number) {
  router.push({ query: { ...route.query, deal: id } })
}
const dealOf = (id: number) => crm.dealById.get(id) ?? null
</script>

<template>
  <Sheet v-model:open="open">
    <SheetContent side="right" class="w-full gap-0 overflow-y-auto p-0 sm:max-w-md">
      <SheetHeader class="sticky top-0 z-10 border-b bg-background p-4">
        <!-- крестик окна остаётся под липкой шапкой, а на телефоне окно во весь экран — выход держим в шапке -->
        <SheetClose as-child>
          <Button type="button" variant="ghost" class="-mt-2 -ml-3 h-11 w-fit gap-1 px-3">
            <ChevronLeft class="size-5" /> Назад
          </Button>
        </SheetClose>
        <SheetTitle>{{ drill?.title }}</SheetTitle>
        <SheetDescription :class="!drill?.description && 'sr-only'">
          {{ drill?.description || 'Что за этой цифрой' }}
        </SheetDescription>
        <div v-if="(drill?.tabs.length ?? 0) > 1" class="mt-2 inline-flex flex-wrap gap-1 rounded-full bg-muted p-1">
          <button
            v-for="(t, i) in drill?.tabs" :key="t.name" type="button"
            :class="cn('h-8 rounded-full px-3 text-sm font-semibold', tab === i ? 'bg-background shadow-sm' : 'text-muted-foreground')"
            @click="tab = i"
          >
            {{ t.name }} · {{ (t.deals ?? t.payments ?? []).length }}
          </button>
        </div>
      </SheetHeader>

      <div v-if="current" class="space-y-2 p-4">
        <!-- платежи -->
        <template v-if="current.payments">
          <button
            v-for="p in current.payments" :key="p.id" type="button"
            class="block w-full rounded-2xl border bg-background p-3 text-left transition hover:border-foreground/25"
            @click="openDeal(p.deal)"
          >
            <div class="flex items-center gap-2">
              <b class="text-base tabular-nums">{{ money(n(p.amount)) }}</b>
              <small class="ml-auto text-xs text-muted-foreground">{{ fdate(p.paid_on) }}</small>
            </div>
            <small class="block truncate text-xs text-muted-foreground">
              №{{ dealOf(p.deal)?.number ?? p.deal }} · {{ crm.clientName(dealOf(p.deal)?.client ?? null) }} · {{ crm.staffName(dealOf(p.deal)?.manager) }}
            </small>
            <small v-if="p.share !== null" class="block text-xs text-muted-foreground tabular-nums">
              товар {{ money(Math.round(n(p.amount) * p.share)) }} · нанесение {{ money(Math.round(n(p.amount) * (1 - p.share))) }}
            </small>
            <small v-else class="block text-xs text-muted-foreground">в сделке нет позиций — не понять, за что</small>
            <small v-if="p.note" class="block text-xs">{{ p.note }}</small>
          </button>
        </template>

        <!-- сделки -->
        <template v-else>
          <div v-for="d in current.deals" :key="d.id" class="space-y-1">
            <DealCard :deal="d" show-manager />
            <p v-if="current.note?.(d)" class="px-3 text-xs text-muted-foreground">
              {{ current.note(d) }}
            </p>
          </div>
        </template>

        <p v-if="!(current.deals ?? current.payments ?? []).length" class="py-10 text-center text-sm text-muted-foreground">
          Здесь пусто
        </p>
      </div>
    </SheetContent>
  </Sheet>
</template>
