<script setup lang="ts">
import type { Deal } from '~/types/crm'
import { FileText, Loader2, Send } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { accessToken, api, API_BASE } from '~/api/directus'
import { whatsappHref } from '~/utils/crm'

/**
 * Коммерческое предложение по сделке: PDF с фото товаров (расширение crm-kp) и отправка клиенту в WhatsApp через Wazzup.
 */
const props = defineProps<{ deal: Deal }>()

const crm = useCrmStore()
const { confirm } = useConfirm()

const opening = ref(false)
const sending = ref(false)
const phone = computed(() => (props.deal.client ? crm.clientById.get(props.deal.client)?.phone ?? null : null))
const waNumber = computed(() => whatsappHref(phone.value).replace('https://wa.me/', '+'))

async function openPdf() {
  // окно открываем сразу по нажатию — иначе браузер посчитает его всплывающей рекламой
  const win = window.open('', '_blank')
  opening.value = true
  try {
    const token = await accessToken()
    const response = await fetch(`${API_BASE}/crm-kp/deals/${props.deal.id}/pdf`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      throw new Error(body?.errors?.[0]?.message ?? 'Не удалось собрать КП')
    }
    const url = URL.createObjectURL(await response.blob())
    if (win)
      win.location.href = url
    else
      window.location.href = url
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  catch (error) {
    win?.close()
    toast.error((error as Error).message)
  }
  finally {
    opening.value = false
  }
}

async function send() {
  if (!(await confirm({ title: 'Отправить КП в WhatsApp?', description: `КП №${props.deal.number} в PDF уйдёт клиенту на ${waNumber.value} с номера компании.`, action: 'Отправить' })))
    return
  sending.value = true
  try {
    const r = await api<{ phone: string }>(`/crm-kp/deals/${props.deal.id}/whatsapp`, { method: 'POST' })
    toast.success(`КП отправлено в WhatsApp на ${r.phone}`)
    await crm.refreshDeal(props.deal.id)
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    sending.value = false
  }
}
</script>

<template>
  <div class="grid grid-cols-2 gap-2">
    <Button type="button" variant="outline" class="h-11 rounded-2xl" :disabled="opening" @click="openPdf">
      <Loader2 v-if="opening" class="animate-spin" /><FileText v-else /> КП (PDF)
    </Button>
    <Button type="button" class="h-11 rounded-2xl" :disabled="sending || !waNumber" :title="waNumber ? '' : 'У клиента нет телефона'" @click="send">
      <Loader2 v-if="sending" class="animate-spin" /><Send v-else /> КП в WhatsApp
    </Button>
  </div>
</template>
