# eBay File Exchange template

`/api/batch` builds listing CSVs by filling in a real eBay File Exchange
template rather than guessing at eBay's column names.

To enable CSV output:

1. In eBay Seller Hub, go to **File Exchange > Download Templates** and grab
   the DVDs & Movies (or generic FixedPrice) listing template as CSV.
2. Save it here as `ebay-file-exchange-template.csv`, unmodified — keep its
   `#INFO` header rows and column header row exactly as downloaded.

`lib/csv.js` reads that file's header row and matches columns by name
(Title, Description, Price/StartPrice, Category, PicURL/Photo, and the
`C:Format`, `C:Movie/TV Title`, `C:Genre`, `C:Director`, `C:Actor`,
`C:Studio`, `C:Rating`, `C:Region Code`, `C:Number of Discs` item specifics).
Any column it can't match is left blank rather than guessed.

Until this file exists, `/api/batch` still returns priced/flagged results as
JSON — it just omits the `csv` field.
