<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { api, errorMessage } from '../../shared/api'
import { closeSaveTemplate, saveTemplateRequest } from '../../shared/templates'
import { toast } from '../../ui/toast'

const request = saveTemplateRequest.value!
const name = ref(request.defaultName)
const workMonthEnabled = ref(request.suggestWorkMonth)
const titlePattern = ref('{YYYY}年{M}月')
const cleanWorkMonth = ref(true)
const saving = ref(false)
const failure = ref('')
const nameInput = ref<HTMLInputElement | null>(null)

onMounted(async () => {
  await nextTick()
  nameInput.value?.focus()
  nameInput.value?.select()
})

const canSubmit = computed(() => !saving.value && name.value.trim().length > 0)

const exampleTitle = computed(() => {
  const now = new Date()
  const year = String(now.getFullYear()).padStart(4, '0')
  const month = now.getMonth() + 1
  const pattern = titlePattern.value.trim() || '{YYYY}年{M}月'
  return pattern
    .replaceAll('{YYYY}', year)
    .replaceAll('{MM}', String(month).padStart(2, '0'))
    .replaceAll('{M}', String(month))
})

async function submit() {
  if (!canSubmit.value) return
  saving.value = true
  failure.value = ''
  try {
    await api('templates', {
      method: 'POST',
      json: {
        name: name.value.trim(),
        kind: 'document',
        content: request.content,
        ...(workMonthEnabled.value
          ? {
              workMonth: {
                enabled: true,
                titlePattern: titlePattern.value.trim() || '{YYYY}年{M}月',
              },
              cleanWorkMonth: cleanWorkMonth.value,
            }
          : {}),
      },
    })
    toast(workMonthEnabled.value ? '工作月模板已保存' : '文档模板已保存', 'success')
    closeSaveTemplate(true)
  } catch (e) {
    failure.value = errorMessage(e)
  } finally {
    saving.value = false
  }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.isComposing && e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') {
    e.preventDefault()
    void submit()
  }
}
</script>

<template>
  <DialogRoot :open="true" @update:open="open => !open && !saving && closeSaveTemplate(false)">
    <DialogPortal>
      <DialogOverlay class="yy-overlay" />
      <DialogContent class="yy-dialog yy-save-template-dialog" :aria-describedby="undefined" @keydown="onKeydown">
        <DialogTitle class="yy-dialog-title">保存为文档模板</DialogTitle>
        <label class="yy-dialog-label" for="yy-save-template-name">模板名称</label>
        <input
          id="yy-save-template-name"
          ref="nameInput"
          v-model="name"
          class="yy-input"
          placeholder="例如：工作记录"
        />

        <label class="yy-save-template-option">
          <input v-model="workMonthEnabled" type="checkbox" />
          <span>
            <strong>按工作月生成</strong>
            <small>新建文档时选择年月，自动生成日历范围与 W1–W5 工作周</small>
          </span>
        </label>

        <div v-if="workMonthEnabled" class="yy-save-template-extra">
          <label class="yy-dialog-label" for="yy-save-template-pattern">文档标题格式</label>
          <input
            id="yy-save-template-pattern"
            v-model="titlePattern"
            class="yy-input"
            placeholder="{YYYY}年{M}月"
          />
          <p class="yy-save-template-hint">支持 {YYYY}、{M}、{MM}，示例：{{ exampleTitle }}</p>

          <label class="yy-save-template-option compact">
            <input v-model="cleanWorkMonth" type="checkbox" />
            <span>
              <strong>清理现有日历事件与各周内记录</strong>
              <small>保留 TODO 等其余章节，只保存干净的月度框架</small>
            </span>
          </label>
        </div>

        <p v-if="failure" class="yy-save-template-error">{{ failure }}</p>

        <div class="yy-dialog-actions">
          <button type="button" class="yy-btn" :disabled="saving" @click="closeSaveTemplate(false)">取消</button>
          <button type="button" class="yy-btn primary" :disabled="!canSubmit" @click="submit">
            {{ saving ? '正在保存…' : '保存' }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
