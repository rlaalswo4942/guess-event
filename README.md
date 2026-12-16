# 금액 맞히기

이름과 예상 금액을 받고, 정답을 올리면 가장 가까운 사람을 자동으로 뽑는 이벤트 사이트.

- 참가: https://rlaalswo4942.github.io/guess-event/
- 큰 화면용 쪽지판: https://rlaalswo4942.github.io/guess-event/#board
- 관리: https://rlaalswo4942.github.io/guess-event/#admin (비밀번호 필요)

## 규칙

- 한 기기에서 한 명. 정답 발표 전까지 자기 기록을 고칠 수 있다.
- 같은 이름은 두 번 등록되지 않는다.
- 정답을 올리는 순간 접수가 마감된다.
- 누가 얼마를 적었는지 쪽지로 모두에게 공개된다. 참가 화면에서는 자기 금액을 적은 뒤에 보인다.
- 정답보다 크든 작든 차이만 본다. 차이가 같으면 공동 당첨.

## 설치

`supabase.sql`의 `__ADMIN_PW__`를 관리자 비밀번호로 바꿔 Supabase SQL Editor에서 실행한다. 비밀번호를 바꿀 때도 같다.

## 테스트

`npm i --no-save @electric-sql/pglite playwright && node test.cjs`
