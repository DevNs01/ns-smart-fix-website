begin;

-- Apply after all production traffic has switched to the service-role API.
revoke all on function public.next_document_number(text, date), public.next_finance_number(text, date)
from public, anon, authenticated;

commit;
