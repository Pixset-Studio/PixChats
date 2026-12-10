-- ============================================================
-- PixChats — Разрешаем участникам чата видеть статус прочтения (синие галочки ✓✓)
-- и включаем Realtime для таблицы chat_read_state
-- ============================================================

drop policy if exists chat_read_state_select_own on chat_read_state;

create policy chat_read_state_select_member on chat_read_state
  for select using (
    user_id = auth.uid()
    or public.is_chat_member(chat_id, auth.uid())
  );

drop policy if exists chat_read_state_delete_own on chat_read_state;

create policy chat_read_state_delete_own on chat_read_state
  for delete using (user_id = auth.uid());

do $$
begin
  alter publication supabase_realtime add table chat_read_state;
exception
  when duplicate_object then null;
end $$;
