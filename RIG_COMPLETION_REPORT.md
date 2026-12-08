# Báo cáo hoàn thiện Auto-Rig và Rig Editor

## Phase 0 — Chẩn đoán và chặn rig lỗi

- Xác nhận chọn `None` vẫn có thể tạo skeleton chỉ có bone gốc rồi skin mesh vào bone đó, khiến pipeline báo xong dù rig không dùng được.
- Chặn `None`; thêm kiểm tra số bone tối thiểu, mesh lỗi, bone trùng vị trí và bone nhận trên 80% vertex.
- Thêm debug log có điều kiện và nhánh dùng skeleton có sẵn. Nhánh này kiểm tra skeleton, map alias bone và giữ nguyên `skinIndex`/`skinWeight`.
- KayKit Barbarian thật trong archive có đúng 23 bone và 7 SkinnedMesh như mô tả.

## Phase 1 — Template theo tỉ lệ model

- Thêm template dữ liệu `Humanoid`, `Chibi`, `Chibi + Extras`, `Custom` tại `src/rigging/RigTemplates.ts`.
- Tên bone chuẩn được giữ để dùng với clip hiện có. Extras có thể bật riêng tai, đuôi, áo choàng.
- Bone được tính theo chiều cao model và neo tại tâm đáy bounding box trong hệ tọa độ cục bộ.

## Phase 2 — Rig Editor

- Có chọn bone trong cây/viewport, gizmo di chuyển/xoay, chế độ chỉ di chuyển bone được chọn, mirror L/R, đổi parent, thêm/xóa/đổi tên, snap, reset và undo/redo.
- Có handle theo tỉ lệ model, X-ray, ẩn/hiện nhóm và cô lập mesh.
- Hiện khoảng cách đến parent/child và cảnh báo khi bone quá gần. Xóa bone giữ object phụ đang gắn vào; undo khôi phục parent và transform.
- Chỉnh rig trong preview được giữ qua bước skinning cùng undo history và baseline reset.

## Phase 3 — Skin Chibi và phụ kiện

- Phụ kiện nhận diện theo tên hoặc kích thước được gắn cứng vào bone; mesh thân được skin mềm với tối đa 4 ảnh hưởng mỗi vertex và tổng weight bằng 1.
- Có chỉnh độ cứng vùng đầu, heatmap weight và số liệu skin mềm/gắn cứng riêng.
- Khi thay skeleton cũ bằng template mới, bone nguồn không còn dùng được dọn khỏi hierarchy để tránh xương chồng trong viewport.
- Retarget clip map các tên KayKit/Mixamo về bone chuẩn, căn lại translation theo bind pose và bỏ track của bone phụ không có trên template đích.

## Phase 4 — Kiểm tra

- Kiểm thử thực tế từ `KayKit_Adventurers_2.0_FREE.zip`:

  | Model | Skeleton nguồn | Mesh nguồn | Kết quả template Chibi |
  |---|---:|---:|---|
  | Barbarian | 23 bone | 7 | Skin hợp lệ, 20 bone mới |
  | Knight | 23 bone | 9 | Skin hợp lệ, 20 bone mới |
  | Mage | 23 bone | 8 | Skin hợp lệ, 20 bone mới |
  | Ranger | 23 bone | 8 | Skin hợp lệ, 20 bone mới |

- Trên cả bốn model, nhánh skeleton có sẵn map tên KayKit và giữ nguyên skin attributes. Nhánh tạo Chibi mới dọn bone cũ, áp dụng clip `Idle_A`/`Walking_A`, chỉnh bone đầu rồi gán lại skin với weight chuẩn hóa.
- Barbarian export/reload giữ 7 SkinnedMesh và hai clip. Lượt GLB này dùng fixture bỏ texture nhúng để chạy được trong Node; phần hình ảnh texture chưa được kiểm tra trực quan.
- Kiểm thử ad hoc trên model thật: 9/9 pass; test tạm và asset trích xuất đã được dọn khỏi workspace.
- `npm.cmd run lint`: pass.
- `npm.cmd run test -- --run`: 9 file, 78 test pass.
- `npm.cmd run build`: pass; Vite cảnh báo bundle JS khoảng 1.33 MB lớn hơn 500 kB.
- `git diff --check`: pass.
- Chưa có model người tỉ lệ thực tế hoặc model có tai/đuôi riêng trong archive KayKit đã dùng; các profile đó được kiểm tra bằng fixture tổng hợp. Browser preview không có sẵn trong phiên nên chưa kiểm tra UI trực quan/console.

## File thuộc phần Auto-Rig/Rig Editor

- `src/rigging/RigTemplates.ts` — template và nhóm extras.
- `src/rigging/AutoRigWorkflow.ts` — template, skin, chất lượng, alias và retarget clip.
- `src/rigging/RigEditorController.ts` — thao tác viewport và undo.
- `src/rigging/pipeline.test.ts`, `src/rigging/RigEditorController.test.ts` — test pipeline/editor.
- `src/combat-ui/AutoRigPanel.tsx`, `src/combat-ui/RigEditorPanel.tsx` — giao diện.
- `src/combat/StudioEngine.ts`, `src/App.tsx` — tích hợp vào luồng hiện có.

Auto-weight là ước lượng theo khoảng cách và heuristic nhận diện phụ kiện; model phức tạp vẫn có thể cần chỉnh tay trong Rig Editor. Các tab khác không được thay đổi có chủ đích trong phần công việc này.

## Phase 5 — Nghiệm thu cuối

- [x] Không còn trạng thái rig hợp lệ chỉ có một bone: `None` bị chặn; bước hoàn tất kiểm tra `summary.valid` trước khi báo xong.
- [x] Nút tạo rig bị vô hiệu khi chọn `None`; handler cũng chặn luồng trực tiếp.
- [x] Model có skeleton hiện nút dùng skeleton có sẵn; đã kiểm tra KayKit Barbarian 23 bone/7 mesh và ba nhân vật khác, giữ nguyên skin weights.
- [x] Có bốn template Humanoid, Chibi, Chibi + Extras, Custom.
- [x] Rig Editor có chọn, di chuyển/xoay, đổi parent, thêm/xóa/đổi tên, mirror, snap, undo/redo, reset và gán lại skin.
- [x] Handle tỉ lệ theo model, X-ray, ẩn/hiện nhóm và cô lập mesh.
- [x] Skin mềm/gắn cứng, chuẩn hóa weight và số liệu tổng kết được kiểm tra bằng test; clip KayKit Idle/Walking chạy trên rig Chibi mới.
- [x] Test dữ liệu rig cũ, skin attributes và GLB round-trip pass.
- [ ] Kiểm tra trực quan tab Auto-Rig, console trình duyệt và các tab khác chưa chạy được vì browser preview không khả dụng trong phiên này.
