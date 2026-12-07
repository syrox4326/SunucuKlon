// Content of the "Nasıl hesaplıyoruz" sheet. Plain language first, the numbers after.

export const METHOD_HTML = `
<h3>Kısaca</h3>
<p>Her 15 dakikada bir sekiz deterministik modeli, beş ensemble sistemini (yaklaşık 160 farklı senaryo) ve Türkiye'deki konumlar için MGM'nin gözlem ve tahminlerini çekiyoruz. Her senaryoyu aynı kar modelinden geçirip sonuçları ağırlıklandırıyoruz. Ekrandaki olasılıklar, bu senaryoların yüzde kaçında olayın gerçekleştiğini gösterir.</p>

<h3>Kaynaklar</h3>
<ul>
  <li><strong>ECMWF IFS</strong> (Avrupa): doğrulama istatistiklerinde genellikle en başarılı küresel model. Ağırlık 1,35.</li>
  <li><strong>ICON</strong> (DWD, Almanya) ve <strong>UKMO</strong> (Met Office): yüksek çözünürlüklü bölgesel yuvalarla. Ağırlık 1,15.</li>
  <li><strong>GFS</strong> (NOAA, ABD): ağırlık 1,0. <strong>GEM</strong> (Kanada): ağırlık 0,9.</li>
  <li>Ek modeller: <strong>ECMWF AIFS</strong> (yapay zekâ), <strong>Météo-France</strong> ARPEGE/AROME ve <strong>JMA</strong>.</li>
  <li>Ensemble sistemleri: ECMWF ENS (51 üye), NOAA GEFS (31), ICON-EPS (40), ECCC GEPS (21), MOGREPS-G (18). ECMWF'nin üye sayısı fazla olduğu için sistemler üye sayısına göre değil sistem ağırlığına göre birleştirilir (ECMWF %30, GEFS ve ICON %20, GEPS ve MOGREPS %15).</li>
  <li><strong>MGM</strong>: istasyon gözlemi (sıcaklık, kar yüksekliği) ve 5 günlük resmî tahmin. Ölçülmüş kar yüksekliği varsa başlangıç kar örtüsü olarak model analizlerinin yerine bu kullanılır.</li>
</ul>
<p>Model verileri Open-Meteo üzerinden alınır. MGM servisi tarayıcıdan doğrudan erişime her zaman izin vermediğinden, gerekirse açık bir CORS aktarıcısı denenir. Kaynaklar listesinde hangi yolun çalıştığı yazar.</p>

<h3>1. Yağış türü</h3>
<p>Yağışın kar mı yağmur mu olarak düştüğünü <strong>yaş termometre sıcaklığı</strong> (Stull 2011) belirler; kuru havada kar, 0 °C'nin birkaç derece üzerinde bile yere ulaşabilir. Yaş termometre sıcaklığı 1,1 °C civarındayken kar ve yağmur olasılığı eşittir. Buna donma seviyesinin konum yüksekliğine uzaklığı (kar genellikle 0 °C seviyesinin 250–300 m altına kadar iner) ve modelin kendi kar/yağmur ayrımı eklenir.</p>

<h3>2. Kar miktarı</h3>
<p>Modellerin verdiği sıvı yağış, sıcaklığa bağlı bir <strong>kar/su oranıyla</strong> santimetreye çevrilir: 0 °C civarında ıslak, ağır kar için yaklaşık 9:1; −5 °C'de 13:1; −10 °C civarında kabarık kar için 17:1. Sabit 10:1 oranı soğuk havada karı az, ılık havada fazla gösterir; bu yüzden kullanılmaz.</p>

<h3>3. Yerde tutma</h3>
<p>Düşen karın ne kadarının yere değdiği anda erimeden kaldığı, <strong>zemin sıcaklığına</strong> (modellerin 0 cm toprak sıcaklığı; yoksa havadan gecikmeli tahmin) ve <strong>yağış şiddetine</strong> bağlıdır. Yoğun kar, ılık zemini soğutarak tutunabilir; zayıf kar sıcak zeminde erir. Yerde zaten kar varsa yeni kar daha az erir.</p>

<h3>4. Kar örtüsünün değişimi</h3>
<p>Kar örtüsü saat saat hesaplanır: 0 °C üzerindeki her derece-saat için erime, öğle saatlerinde açık gökte güneş etkisi, kar üzerine yağan yağmurun eritmesi ve sıcak zeminden alttan erime düşülür. Taze kar kendi ağırlığıyla günde yaklaşık %8 oturur. <strong>Ulaşabileceği kalınlık</strong>, bu hesabın vardığı en yüksek değerdir.</p>

<h3>5. Olasılıklar ve aralıklar</h3>
<ul>
  <li><strong>Kar yağışı ihtimali</strong>: en az 0,5 cm kar üreten senaryoların ağırlıklı oranı (%75 ensemble, %25 deterministik model oyu).</li>
  <li><strong>Yerde tutma ihtimali</strong>: kar örtüsünü en az 1 cm artıran senaryoların oranı.</li>
  <li><strong>%80 aralığı</strong>: senaryoların 10. ve 90. yüzdelikleri. <strong>Kötü senaryo</strong>, 90. yüzdeliktir.</li>
  <li><strong>Tahmin güveni</strong>: kaynakların ne kadar hemfikir olduğu, aralığın genişliği ve tahmin süresinin uzunluğundan hesaplanır.</li>
</ul>

<h3>Sınırlar</h3>
<p>Modeller bir ızgara hücresinin ortalamasını verir; vadi tabanı, tepe, şehir içi ısı adası ve deniz kıyısı farkları birkaç santimetrelik sapma yaratabilir. Kar/su oranı yalnızca yüzey sıcaklığından tahmin edilir, atmosferin dikey yapısı hesaba katılmaz. Göl etkili kar ve konvektif sağanaklar küresel modellerde zayıf temsil edilir. Ensemble verisi 7 gün, deterministik veriler 10 güne kadar uzanır.</p>
<p>Modeller günde 2–4 kez çalışır; 15 dakikalık yenileme, anlık gözlemleri ve yeni model çıktılarını yayımlanır yayımlanmaz yakalamak içindir.</p>
`;
