import pathlib, tempfile, unittest, zipfile
from excel import patch_sheet, export_copy

class ExcelPatchTests(unittest.TestCase):
    def test_target_cells_only_and_style_preserved(self):
        src=b'<worksheet><sheetData><row r="4"><c r="A4" t="inlineStr"><is><t>Original</t></is></c><c r="P4" s="7"/><c r="Q4"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>'
        out=patch_sheet(src,{'P4':'MC8T-J94K-LT','R4':'MC8T-J94K-LT'})
        self.assertIn(b'<c r="P4" s="7" t="inlineStr"><is><t>MC8T-J94K-LT</t></is></c>',out)
        self.assertIn(b'<c r="Q4"><f>1+2</f><v>3</v></c>',out)
        self.assertIn(b'<c r="A4" t="inlineStr"><is><t>Original</t></is></c>',out)
        self.assertIn(b'<c r="R4" t="inlineStr"><is><t>MC8T-J94K-LT</t></is></c>',out)
    def test_rejects_nonblank_formula_missing_row_and_invalid_code(self):
        src=b'<worksheet><sheetData><row r="4"><c r="P4"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>'
        for patch in [{'P4':'MC8T-J94K-LT'},{'P5':'MC8T-J94K-LT'},{'R4':'BAD'}]:
            with self.assertRaises(ValueError):patch_sheet(src,patch)
    def test_export_preserves_other_parts_and_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as td:
            src=pathlib.Path(td)/'source.xlsx';dest=pathlib.Path(td)/'out.xlsx'
            with zipfile.ZipFile(src,'w') as z:z.writestr('xl/worksheets/sheet1.xml',b'old');z.writestr('other.xml',b'original')
            before=src.read_bytes();export_copy(src,dest,'xl/worksheets/sheet1.xml',b'new')
            self.assertEqual(before,src.read_bytes())
            with zipfile.ZipFile(dest) as z:self.assertEqual(z.read('other.xml'),b'original');self.assertEqual(z.read('xl/worksheets/sheet1.xml'),b'new')
            with self.assertRaises(ValueError):export_copy(src,dest,'xl/worksheets/sheet1.xml',b'new')

if __name__=='__main__':unittest.main()
