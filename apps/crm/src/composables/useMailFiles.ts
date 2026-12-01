import { toast } from 'vue-sonner'

/** Вложения к письму: загружаются сразу при выборе, в письмо уходят id файлов. */
export interface MailFile {
  key: string
  name: string
  size: number
  id: string | null
  error: boolean
}

const MAX_TOTAL = 20 * 1024 * 1024

export function useMailFiles() {
  const { upload } = useMail()
  const files = ref<MailFile[]>([])
  const busy = computed(() => files.value.some(f => !f.id && !f.error))
  const total = computed(() => files.value.reduce((a, f) => a + f.size, 0))

  async function add(list: FileList | File[] | null) {
    for (const file of Array.from(list ?? [])) {
      if (total.value + file.size > MAX_TOTAL) {
        toast.error(`«${file.name}» не влезает: вложения до 20 МБ на письмо`)
        continue
      }
      const item = reactive<MailFile>({ key: `${file.name}-${file.size}-${Date.now()}`, name: file.name, size: file.size, id: null, error: false })
      files.value.push(item)
      upload(file)
        .then(r => (item.id = r.id))
        .catch((error) => {
          item.error = true
          toast.error(`Не загрузился «${file.name}»: ${(error as Error).message}`)
        })
    }
  }

  const remove = (key: string) => (files.value = files.value.filter(f => f.key !== key))
  const ids = () => files.value.filter(f => f.id).map(f => f.id!)
  const clear = () => (files.value = [])

  return { files, busy, add, remove, ids, clear }
}
